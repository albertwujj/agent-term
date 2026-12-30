const {
  findAnchorForLine,
  findAnchorsForRange,
  findHeadingByFragment,
  getSectionHierarchyForLine,
  renderMarkdownDocument,
} = require('./markdown-render');
const {
  diffTableCells,
  findDeletionAnchorRanges,
  findInsertedTextRanges,
  findReplacementAnchor,
  getLineDiffOpcodes,
  mapIntactAnchors,
  unchangedLineShift,
} = require('./markdown-change-diff');
const { isFindShortcut } = require('./search-shortcut');
const { classifyMarkdownLink } = require('./md-link-target');
const { findSentenceRange } = require('./sentence-selection');
const { snapStart, snapEnd, snapRangeToWords, startsNewWord, HOLD_WORD_MS } = require('./word-snap');
const { createWheelTurns, wheelDeltaPx } = require('./wheel-turns');
const { copyImageToClipboard } = require('./image-clipboard');
const { createFullscreenViewer } = require('./fullscreen-viewer');
const { openImageInspector } = require('./image-inspector');
const { COLUMN_VIEW_CLASSES, createFullView, ensureViewStyles, signViewButton } = require('./full-view');
const { countsOnTerminal, createWaiting, unsentCount } = require('./waiting-bar');
const { PAGE_LEAST, columnRoom } = require('./terminal-dock');
const { SHOWN_MS, createViewerBand } = require('./viewer-band');
const { createUnseenTracker, elementIsShown } = require('./viewer-updates');
const { createComposer, toPromptAction, shiftModEnterLabel, modKeyLabel, isModKey, isMac, isPasteCommentShortcut } = require('./comment-ui');
const { threadAwaitsAgent, threadIsAnswered, threadHasBeenAnswered, passageToCome } = require('./agent-journal');
const { createReplyShownClock, unseenReplies } = require('./unseen-replies');
const { sentView, draftsOf } = require('./thread-drafts');
const { threadRefText, threadRefNumber } = require('./thread-ref');
const { quotesToShow, quoteRuns } = require('./thread-quote');
const {
  isPlainCommentKey,
  isCommentEntryKey,
  isEditEntryKey,
  isMutatingEntryKey,
  markWrapping,
  createMarkEngine,
  gapCharAtPoint,
  blockEndAtPoint,
  blockStartAtPoint,
  blockAtPoint,
  emptyCellAtPoint,
  settleGapInsertions,
  markGapCaret,
  unmarkGapCaret,
  cellOf,
  cellPositionFor,
  serializeMarkedBlock,
  overlayToEnvelope,
  wrapEditEnvelope,
  parseEditEnvelope,
  buildEnvelopeDiffNode,
  buildEnvelopeChangeNode,
} = require('./edit-marks');

const BROAD_SELECTION_CHAR_LIMIT = 240;
const BROAD_SELECTION_WORD_LIMIT = 45;
const MARKDOWN_REFRESH_POLL_MS = 1000;
const MARKDOWN_REFRESH_DEBOUNCE_MS = 250;
const MARKDOWN_REFRESH_PULSE_MS = 9000;
const MARKDOWN_CHANGE_HIGHLIGHT_MAX_AGE = 2;
const MARKDOWN_CHANGE_FLASH_MS = 9300;
const HELD_REFRESH_NOTE = 'agent updated · reconciles on send';
// What rests on the page until a Send takes it, besides an edited block: a
// comment, the note on an edit, a reply, and words whose place is gone.
const WAITING_AT_REST = '.md-queued-comment-mark, .md-pending-note-mark, .md-thread-draft-mark, .md-draft-unplaced';

function findMarkdownSearchRanges(text, query) {
  const haystack = String(text == null ? '' : text);
  const needle = String(query == null ? '' : query);
  if (!needle) return [];

  const lowerHaystack = haystack.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const ranges = [];
  let index = 0;
  while ((index = lowerHaystack.indexOf(lowerNeedle, index)) !== -1) {
    ranges.push({ start: index, end: index + needle.length });
    index += Math.max(1, needle.length);
  }
  return ranges;
}

// isPlainCommentKey / isCommentEntryKey / isEditEntryKey / isMutatingEntryKey
// (the first-key dispatch) now live in edit-marks.js, shared with the review
// viewer's commit-message editor.

// Merged word-diff of one line pair via common prefix/suffix trim: the middle
// is what changed. One representation drives both the in-place pending view
// and the [Edit] envelope, so user and agent see the same picture.
function diffMergedParts(oldText, newText) {
  let p = 0;
  const maxP = Math.min(oldText.length, newText.length);
  while (p < maxP && oldText[p] === newText[p]) p += 1;
  let s = 0;
  const maxS = maxP - p;
  while (s < maxS && oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]) s += 1;
  // Minimal char diff — the most precise picture of what changed. A prior
  // word-boundary snap was asymmetric (it grew the prefix but not the suffix),
  // so a merge like "final text" -> "finatext" rendered as the duplicated
  // "final finatext"; snapping to whole tokens instead dragged in trailing
  // punctuation ("final text." / "finatext."), equally noisy. Minimal simply
  // strikes what was removed and underlines what was added, never duplicating.
  return {
    prefix: oldText.slice(0, p),
    del: oldText.slice(p, oldText.length - s),
    ins: newText.slice(p, newText.length - s),
    suffix: oldText.slice(oldText.length - s),
  };
}

function isTypingTarget(target) {
  if (!target || !target.closest) return true;
  const tagName = target.tagName ? target.tagName.toUpperCase() : '';
  if (target.isContentEditable) return false;
  if (tagName === 'TEXTAREA' && target.classList.contains('xterm-helper-textarea')) return true;
  if (tagName === 'INPUT' || tagName === 'SELECT' || tagName === 'TEXTAREA') return false;
  return true;
}

function getRenderedText(element) {
  if (!element) return '';
  const text = element.innerText != null ? element.innerText : element.textContent;
  return String(text || '').trim();
}

function countWords(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

function isBroadMarkdownSelection({ selectedText, multiBlock }) {
  return !!multiBlock
    || String(selectedText || '').length > BROAD_SELECTION_CHAR_LIMIT
    || countWords(selectedText) > BROAD_SELECTION_WORD_LIMIT;
}

function hashString(value) {
  const text = String(value == null ? '' : value);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash) ^ text.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

function getMarkdownReadSignature(result) {
  if (!result || !result.success) return '';
  return [
    result.path || '',
    Number.isFinite(result.mtimeMs) ? result.mtimeMs : '',
    Number.isFinite(result.size) ? result.size : '',
    hashString(result.content || ''),
  ].join('|');
}

function getMarkdownStatSignature(result) {
  if (!result || !result.success) return '';
  if (!Number.isFinite(result.mtimeMs) || !Number.isFinite(result.size)) return '';
  return [
    result.path || '',
    result.mtimeMs,
    result.size,
  ].join('|');
}

function escapeSelectorValue(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}

function autoGrowTextarea(textarea) {
  if (!textarea) return;
  textarea.style.height = 'auto';
  const computed = window.getComputedStyle(textarea);
  const lineHeight = parseFloat(computed.lineHeight) || 20;
  const padding = (parseFloat(computed.paddingTop) || 0) + (parseFloat(computed.paddingBottom) || 0);
  const maxHeight = lineHeight * 6 + padding;
  const nextHeight = Math.min(Math.max(textarea.scrollHeight, lineHeight + padding), maxHeight);
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

function ensureStyles() {
  if (document.getElementById('markdown-viewer-style')) return;
  const style = document.createElement('style');
  style.id = 'markdown-viewer-style';
  style.textContent = `
    /* Chrome (shell, bar, hide/roll-up, hue divider, refresh-flash) is the shared
       viewer-band (.vb-shell.vb-md). Only md-specific content theming lives here;
       md drives the band's .vb-refreshed flash itself (pulse until content lands). */
    /* The split view keeps the neutral slate that softens its boundary with the
       black terminal. Full mode nearly covers the terminal, so lift the whole
       neutral surface hierarchy back to the original brighter reading palette.
       The band's .vb-full marker changes alongside its 200ms height transition. */
    .vb-md {
      --vb-bg-transition-duration: 200ms;
      --md-surface: #dadde1;
      --md-scroll-track: #d2d5d9;
      --md-inline-code: #c5c8cc;
      --md-block: #ced1d5;
      --md-panel: #ced1d5;
      --md-landing: #cbced2;
      --md-queued: #c9ccd0;
      color-scheme: light;
      color: #111827;
    }
    .vb-md.vb-full {
      --md-surface: #eef1f5;
      --md-scroll-track: #e9edf2;
      --md-inline-code: #e2e8ef;
      --md-block: #e6ebf1;
      --md-panel: #e5eaf0;
      /* Must stay visibly below --md-surface: the brighter full-mode lift once
         took this to #eef2f7, one step from the #eef1f5 surface — invisible. */
      --md-landing: #dfe4eb;
      --md-queued: #e2e7ee;
    }
    /* A notice over the document from where it was opened (setNotice): in the
       view's top row, where the terminal's sides have their names, so it is
       on the screen when the column opens mid-document. */
    .md-review-notice {
      position: absolute;
      top: 1px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 6;
      max-width: calc(100% - 48px);
      box-sizing: border-box;
      height: 17px;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 0 2px 0 9px;
      border: 1px solid #e6c97a;
      border-radius: 999px;
      background: #fff3d1;
      color: #6e4600;
      font: 500 12px system-ui, -apple-system, "Segoe UI", sans-serif;
      white-space: nowrap;
    }
    .md-review-notice[hidden],
    .md-viewer-scroll.md-table-focus .md-review-notice { display: none; }
    .md-review-notice-text { overflow: hidden; text-overflow: ellipsis; }
    .md-review-notice-text::before { content: '\\26A0\\FE0E  '; }
    .md-review-notice button {
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      line-height: 1;
      padding: 0 5px;
      cursor: pointer;
      opacity: 0.65;
    }
    .md-review-notice button:hover { opacity: 1; }
    .md-viewer-scroll {
      flex: 1 1 auto;
      /* Flex items default to min-height:auto (won't shrink below content), which
         keeps the whitish page from collapsing when the band rolls up — so its
         top edge shows through the collapsed strip. min-height:0 lets it go to 0. */
      min-height: 0;
      overflow: hidden;
      position: relative; /* the edit pill anchors to the band's corner */
      background-color: var(--md-surface);
      transition: background-color 200ms ease;
    }
    /* Modern scrollbars in the viewer — Windows renders the chunky default with
       arrow buttons otherwise. Thin, buttonless, subtle rounded thumb, matching
       the web viewer + terminal. */
    .vb-md ::-webkit-scrollbar { width: 11px; height: 11px; }
    .vb-md ::-webkit-scrollbar-track { background: transparent; }
    .vb-md ::-webkit-scrollbar-thumb {
      background: rgba(128, 128, 128, 0.42);
      border-radius: 7px;
      border: 3px solid transparent;
      background-clip: content-box;
    }
    .vb-md ::-webkit-scrollbar-thumb:hover {
      background: rgba(128, 128, 128, 0.62);
      background-clip: content-box;
    }
    .vb-md ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
    .vb-md ::-webkit-scrollbar-corner { background: transparent; }
    .md-viewer-body {
      box-sizing: border-box;
      width: 100%;
      /* Readable measure per page (~75 chars/line; ch is the "0" width, so 66ch
         overshoots its name in prose). Charter/Georgia: screen serifs with large
         x-heights — the previous serif was just Chromium's default Times. */
      max-width: 66ch;
      margin: 0 auto;
      padding: 22px 20px 28px;
      font-family: Charter, "Bitstream Charter", "Iowan Old Style", Georgia, serif;
      font-size: 17px;
      line-height: 1.62;
      color: #111827;
      /* Break a long unbroken token (URL, hash, identifier) rather than overflow. */
      overflow-wrap: break-word;
    }
    .md-viewer-body ::selection {
      background: #fff3bf;
      color: inherit;
    }
    ::highlight(md-comment-selection) {
      background: rgba(250, 204, 21, 0.38);
      color: inherit;
    }
    /* A queued comment's words: the same yellow, faint, so the words being
       written about stand out from those waiting to be sent. Hovering a
       queued mark lifts its own words to the full yellow (liftQueuedWords). */
    ::highlight(md-queued-selection) {
      background: rgba(250, 204, 21, 0.16);
      color: inherit;
    }
    /* A submitted comment's quoted text, marked while its thread card is open.
       Same yellow the selection wore while composing, softened so an armed
       draft still reads stronger than a readback. */
    ::highlight(md-thread-anchor) {
      background: rgba(250, 204, 21, 0.28);
      color: inherit;
    }
    /* Hover-only change ranges: green marks changed text, cool blue marks a
       surviving anchor for deletion-only changes (the deleted text itself
       cannot be shown). Settled changes show only the gutter bar below —
       the in-text color appears while hovering the barred block. */
    ::highlight(md-change-hover-exact) { background: rgba(27, 141, 76, 0.18); color: inherit; }
    ::highlight(md-change-hover-anchor) { background: rgba(37, 99, 235, 0.16); color: inherit; }
    .md-viewer-body h1,
    .md-viewer-body h2,
    .md-viewer-body h3 {
      line-height: 1.25;
      margin: 1.1em 0 0.45em;
      color: #0f172a;
    }
    .md-viewer-body h1:first-child,
    .md-viewer-body h2:first-child,
    .md-viewer-body h3:first-child {
      margin-top: 0;
    }
    .md-viewer-body h1 { font-size: 1.72em; }
    .md-viewer-body h2 { font-size: 1.38em; }
    .md-viewer-body h3 { font-size: 1.14em; }
    .md-viewer-body h4,
    .md-viewer-body h5,
    .md-viewer-body h6 {
      margin: 1em 0 0.35em;
      line-height: 1.25;
      color: #1f2937;
    }
    .md-viewer-body p,
    .md-viewer-body ul,
    .md-viewer-body ol,
    .md-viewer-body blockquote,
    .md-viewer-body pre,
    .md-viewer-body table {
      margin: 0.7em 0;
    }
    .md-viewer-body ul,
    .md-viewer-body ol {
      padding-left: 1.45em;
    }
    .md-viewer-body li {
      margin: 0.16em 0;
    }
    .md-viewer-body blockquote {
      padding: 0.12em 0 0.12em 0.95em;
      border-left: 3px solid #cbd5e1;
      color: #475569;
    }
    .md-viewer-body img {
      max-width: 100%;
      height: auto;
    }
    .md-viewer-body img.md-image-reserved {
      width: var(--md-image-width);
      height: var(--md-image-height);
      object-fit: contain;
    }
    /* A press that moves a pixel or two would start the browser's own image or
       link drag, which fires no click (so no comment, no ctrl/cmd/alt follow)
       and takes over a drag-select that starts on a link. */
    .md-viewer-body img,
    .md-viewer-body a {
      -webkit-user-drag: none;
    }
    /* A <p align="center"> wrapper in the source (see recognizeHtmlTags):
       the GitHub idiom for an image with its caption beneath it. */
    .md-viewer-body p.md-center {
      text-align: center;
    }
    .md-viewer-body code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
      font-size: 0.92em;
      background-color: var(--md-inline-code);
      border-radius: 4px;
      padding: 0.1em 0.28em;
      transition: background-color 200ms ease;
    }
    .md-viewer-body pre {
      position: relative;
      padding: 12px 14px;
      /* Wrap long code lines instead of scrolling — this is a reading surface, and
         horizontal scroll fights the page-flip flow. pre-wrap keeps indentation;
         overflow-wrap breaks an unbroken token that would still overflow. */
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      background-color: var(--md-block);
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      transition: background-color 200ms ease;
    }
    .md-viewer-body pre code {
      background: transparent;
      border-radius: 0;
      padding: 0;
      font-size: 0.8em;
      line-height: 1.5;
    }
    .md-viewer-body table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.82em;
    }
    .md-viewer-body th,
    .md-viewer-body td {
      border: 1px solid #d8dee6;
      padding: 6px 8px;
      vertical-align: top;
      /* A cell's widest unbroken token (usually a code identifier) otherwise
         sets the table's minimum width, and a wide table juts past the pane
         and gets clipped — the pane hides overflow because scrolling doesn't
         exist here. anywhere lets auto layout always fit the measure; it
         inherits into the code spans that carry most of the long tokens. */
      overflow-wrap: anywhere;
    }
    .md-viewer-body th {
      background-color: var(--md-panel);
      font-weight: 600;
      transition: background-color 200ms ease;
    }
    .md-viewer-body table:not([contenteditable="true"]) thead { cursor: zoom-in; }
    /* The I-beam over link text is the honest cursor here: a plain click puts a
       caret in the block to comment or edit, and only ctrl/cmd/alt+click follows
       the link. Colour and the hover underline still mark it as one. */
    .md-viewer-body a {
      color: #1d4ed8;
      text-decoration: none;
      cursor: text;
    }
    .md-viewer-body a:hover {
      text-decoration: underline;
    }
    /* No hover wash: a wash says what a letter would comment on, so reading
       paints nothing and the click is what changes the page. */
    .md-viewer-body .md-anchor {
      border-radius: 5px;
      transition: background-color 200ms ease, box-shadow 120ms ease;
    }
    /* Settled change marker: the pulse decays into a thin gutter bar riding
       the block (the landing-target idiom), keeping the text itself quiet.
       Age = sends since the change (the turn clock). At 3px, lightness is the
       signal that actually reads, so it climbs in even steps (L 33 → 58 → 78)
       while saturation drops (68 → 40 → 32) — a fresher bar is always louder.
       The hue nudges green → sea-green → mint so each level is also nameable,
       without a shade ladder that proved undecodable. Tuned for normal vision
       by decision; colorblind users customize later. Declared before
       landing/comment-active so those states override. */
    .md-viewer-body .md-change-bar:not(td, th) {
      box-shadow: inset 2px 0 #1b8d4c;
      border-radius: 5px;
    }
    .md-viewer-body .md-change-bar.md-change-age-1:not(td, th) {
      box-shadow: inset 2px 0 #69bfa2;
    }
    .md-viewer-body .md-change-bar.md-change-age-2:not(td, th) {
      box-shadow: inset 2px 0 #b5d9d0;
    }
    /* A table is not marked whole: a bar down a long table says only that
       something in it changed. A cell that changed is outlined, as a sheet
       outlines one, and cells that changed side by side share one outline
       (outlineChangedCells gives each the edges it has to draw), so a new
       row or a new column is one box and not a mark per cell. Where
       something was taken out there is nothing to outline: a line runs
       along the seam it left, in the blue that marks a deletion everywhere
       else (the words beside a cut on hover, a jump to a deleted diff row):
       under the row above for a row that went, over the first row for a
       seam on the table's top edge, and down the left edge of the cell that
       closed up where a cell went. A box is something there, a line
       something gone. Both age by lightness, as a block's bar does. */
    .md-viewer-body :is(td, th):is(.md-change-bar, .md-change-cut, .md-change-cut-top, .md-change-cut-left) {
      --md-change-shade: #1b8d4c;
      --md-change-gone: #2563eb;
      --md-change-edges:
        inset 0 -2px var(--md-seam-b, transparent),
        inset 0 2px var(--md-seam-t, transparent),
        inset 2px 0 var(--md-seam-l, transparent),
        inset 0 1.5px var(--md-box-t, transparent),
        inset -1.5px 0 var(--md-box-r, transparent),
        inset 0 -1.5px var(--md-box-b, transparent),
        inset 1.5px 0 var(--md-box-l, transparent);
      box-shadow: var(--md-change-edges);
    }
    .md-viewer-body :is(td, th).md-change-age-1 { --md-change-shade: #69bfa2; --md-change-gone: #7d9fe8; }
    .md-viewer-body :is(td, th).md-change-age-2 { --md-change-shade: #b5d9d0; --md-change-gone: #c0ceed; }
    .md-viewer-body :is(td, th).md-change-cut { --md-seam-b: var(--md-change-gone); }
    .md-viewer-body :is(td, th).md-change-cut-top { --md-seam-t: var(--md-change-gone); }
    .md-viewer-body :is(td, th).md-change-cut-left { --md-seam-l: var(--md-change-gone); }
    .md-viewer-body :is(td, th).md-change-edge-t { --md-box-t: var(--md-change-shade); }
    .md-viewer-body :is(td, th).md-change-edge-r { --md-box-r: var(--md-change-shade); }
    .md-viewer-body :is(td, th).md-change-edge-b { --md-box-b: var(--md-change-shade); }
    .md-viewer-body :is(td, th).md-change-edge-l { --md-box-l: var(--md-change-shade); }
    /* Residual landing marker: after the arrival flash decays, this is the only
       answer to "where did I jump to". The bar carries the signal — the same
       slate the neutral flash pulses, at the change-bar weight — and the tint
       stays a whisper so the text field remains quiet. */
    .md-viewer-body .md-landing-target {
      background-color: var(--md-landing);
      box-shadow: inset 2px 0 #64748b;
    }
    /* A jump into a table lands on a row (landingRowOf): its cells carry the
       tint, and the bar is the row's, on its first cell. A cell of the row
       that wears a change's mark keeps it. */
    .md-viewer-body :is(td, th).md-landing-target:not(:first-child, .md-change-bar, .md-change-cut, .md-change-cut-top, .md-change-cut-left) { box-shadow: none; }
    /* The block a comment is about wears the comment yellow, paler than a
       selection's: yellow marks what a comment quotes, a few words or a whole
       block. In a table it is the one cell clicked. Left bars stay the change
       and landing markers' own. */
    .md-viewer-body .md-comment-target-active {
      background-color: rgba(250, 204, 21, 0.2);
    }
    .md-viewer-body img.md-copy-image {
      outline: 2px solid #64748b;
      outline-offset: 2px;
    }
    .md-viewer-body mark.md-search-match {
      border-radius: 3px;
      padding: 0 0.04em;
      background: rgba(250, 204, 21, 0.36);
      color: inherit;
    }
    .md-viewer-body mark.md-search-match.current {
      background: rgba(250, 204, 21, 0.68);
      box-shadow: 0 0 0 1px rgba(202, 138, 4, 0.34);
    }
    .md-spread-layout {
      height: 100%;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      column-gap: 34px;
      box-sizing: border-box;
      padding: 0 26px;
    }
    /* One page where two would hold a line shorter than the least the
       document is read at (src/terminal-dock.js, PAGE_LEAST): the page alone
       in the middle, as wide as the column's sheet, turned a page at a time
       (pagesWanted). The right page's copy is out of sight, over the page,
       where what a turn repeats is measured (syncSecondaryPane). */
    .md-spread-layout.md-spread-one {
      grid-template-columns: minmax(0, 680px); justify-content: center;
    }
    .md-spread-one > .md-spread-pane { grid-area: 1 / 1; }
    .md-spread-one > .md-spread-pane.secondary { z-index: 1; display: none; }
    /* Page insets: the pane's padding is the page margin, and the inner
       viewport clips the text, so mid-scroll lines never touch the band
       chrome. The viewport (not the pane) is the scroller. */
    .md-spread-pane {
      --md-pane-pad-top: 18px;
      --md-sheet-inset: 7px;
      position: relative;
      min-width: 0;
      height: 100%;
      overflow: hidden;
      box-sizing: border-box;
      padding: var(--md-pane-pad-top) 0 20px;
      /* The sheet and the recap shade sit at negative z-index: beneath the
         text, above nothing outside this page. */
      isolation: isolate;
    }
    /* Each page is a sheet: a lighter surface with a hairline edge, the band
       showing between the two. In the split view the full-width terminal below
       made the spread read as one wide panel with a hole in it; sheets make it
       two pages, read left then right like any two-page view. Translucent so it
       follows the split/full palettes. A border, not a shadow ring: the pane
       clips, and the sheet runs to its sides. */
    .md-spread-pane::before {
      content: '';
      position: absolute;
      inset: var(--md-sheet-inset) 0;
      z-index: -2;
      box-sizing: border-box;
      background: rgba(255, 255, 255, 0.62);
      border: 1px solid rgba(15, 23, 42, 0.07);
      border-radius: 4px;
      pointer-events: none;
    }
    /* Spread reading advances by whole page-flips only (flipSpread): the
       viewport refuses native scrolling so no intermediate motion exists.
       In a narrow window there is one page (md-spread-one). */
    .md-page-viewport {
      height: 100%;
      overflow: hidden;
      /* The page grid does its own shift compensation (preserveSpreadTopAcross);
         the browser's native scroll anchoring would double-correct under it. */
      overflow-anchor: none;
    }
    /* The recap shade. Adjacent pages overlap by a line or two so a line is never
       split at a page edge and the reader keeps their place across the seam. A
       page that opens with repeated lines is shaded from its sheet's top edge
       down to where fresh text begins: the shade means "already read" and
       nothing else, so unread text is never shaded. Both seams get the same
       shade, the right page's (carried from the facing left page) and the left
       page's (carried across a page turn); with each shade on its own sheet, the
       two reading as a row across the spread is a true reading. Full sheet width
       and attached to the sheet's edge, so it is part of the page rather than a
       box among the text (a text-width grey box reads as a code block). The
       first spread's left page has none; its top is the document's real start.
       One shade rides each (non-scrolling) outer pane, its height set per layout
       pass in JS; beneath the text, so it never dulls a glyph or a highlight. */
    .md-recap-veil {
      position: absolute;
      top: calc(var(--md-sheet-inset) + 1px); /* inside the sheet's hairline edge */
      left: 1px;
      right: 1px;
      z-index: -1;
      display: none; /* JS reveals it (display:block) once there's a recap to mark */
      background: rgba(120, 113, 108, 0.1);
      border-radius: 3px 3px 0 0;
      pointer-events: none;
    }
    .md-spread-pane.secondary .md-viewer-body {
      will-change: transform;
    }
    /* What a cell's notes are laid from (syncCellGaps): the right page's
       article holds them by its transform, the left page's by this, so they
       scroll and clip with the page. contentOffsetTop keeps a block's
       offsetTop counting from the pane, as it did before. */
    .md-spread-pane.primary .md-viewer-body {
      position: relative;
    }
    .md-spread-pane .md-viewer-body {
      min-height: 100%;
    }
    /* Newest-change pulse — mirrors rv-pulse in web-viewer-preload.js (the review
       viewer's pulse). It rides the changed block itself (resolveChangeRecordAnchor
       returns a block-level md anchor): a tint filled behind the text via inset
       box-shadow, plus a solid left accent bar, over three ~3s cycles. box-shadow
       (not background) carries the tint so a code block's own grey shows through,
       and it stays behind the glyphs. Same hue as the settled gutter bars the
       pulse decays into. Riding the element means no overlay and free scroll
       tracking. Keep the curve in sync with rv-pulse-kf. */
    /* One pulse for every change kind — the pulse's job is attention, not
       classification; delete-vs-change lives in the hover ranges. */
    .md-change-pulse {
      border-radius: 4px;
      animation: md-change-pulse-kf 3000ms ease-in-out 3;
      will-change: box-shadow;
      --md-cp-tint: rgba(34, 197, 94, 0.34);
      --md-cp-accent: #16a34a;
      --md-cp-outline: rgba(22, 163, 74, 0.55);
    }
    @keyframes md-change-pulse-kf {
      0%, 72%, 100% {
        box-shadow: inset 2px 0 0 transparent,
                    inset 0 0 0 1px transparent,
                    inset 0 0 0 999px transparent;
      }
      12%, 45% {
        box-shadow: inset 2px 0 0 var(--md-cp-accent),
                    inset 0 0 0 1px var(--md-cp-outline),
                    inset 0 0 0 999px var(--md-cp-tint);
      }
    }
    /* In a table the pulse is the cell's: a changed cell fills green inside
       its outline, which stays drawn through the pulse, and a seam swells
       to a band along it in the seam's blue (--md-cut-x and --md-cut-y say
       which edge: under the row above, over the first row, or down the
       cell's left). One animation for both, so a cell that changed and
       lies on a seam shows both; and a row landed on flashes by it too
       (--md-land-accent, --md-land-tint), so a cell wears its change's mark
       through the flash and one pulse does not start as the other ends. */
    .md-viewer-body :is(td, th):is(.md-change-pulse, .md-change-cut-pulse, .md-change-cut-top-pulse, .md-change-cut-left-pulse) {
      border-radius: 0;
      animation: md-cell-change-pulse-kf 3000ms ease-in-out 3;
      will-change: box-shadow;
    }
    .md-viewer-body :is(td, th).md-change-pulse { --md-pulse-fill: rgba(34, 197, 94, 0.3); }
    .md-viewer-body :is(td, th):is(.md-change-cut-pulse, .md-change-cut-top-pulse, .md-change-cut-left-pulse) {
      --md-pulse-band: rgba(37, 99, 235, 0.3);
    }
    .md-viewer-body :is(td, th).md-change-cut-pulse { --md-cut-y: -1; }
    .md-viewer-body :is(td, th).md-change-cut-top-pulse { --md-cut-y: 1; }
    .md-viewer-body :is(td, th).md-change-cut-left-pulse { --md-cut-x: 1; }
    @keyframes md-cell-change-pulse-kf {
      0%, 72%, 100% {
        box-shadow: var(--md-change-edges, inset 0 0 transparent),
                    inset 2px 0 0 transparent,
                    inset calc(var(--md-cut-x, 0) * 9px) calc(var(--md-cut-y, 0) * 9px) 0 transparent,
                    inset 0 0 0 999px transparent,
                    inset 0 0 0 999px transparent;
      }
      12%, 45% {
        box-shadow: var(--md-change-edges, inset 0 0 transparent),
                    inset 2px 0 0 var(--md-land-accent, transparent),
                    inset calc(var(--md-cut-x, 0) * 9px) calc(var(--md-cut-y, 0) * 9px) 0 var(--md-pulse-band, transparent),
                    inset 0 0 0 999px var(--md-pulse-fill, transparent),
                    inset 0 0 0 999px var(--md-land-tint, transparent);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .md-change-pulse {
        animation: none;
        box-shadow: inset 2px 0 0 var(--md-cp-accent),
                    inset 0 0 0 999px var(--md-cp-tint);
      }
      .md-viewer-body :is(td, th):is(.md-change-pulse, .md-change-cut-pulse, .md-change-cut-top-pulse, .md-change-cut-left-pulse) {
        animation: none;
        box-shadow: var(--md-change-edges, inset 0 0 transparent),
                    inset calc(var(--md-cut-x, 0) * 9px) calc(var(--md-cut-y, 0) * 9px) 0 var(--md-pulse-band, transparent),
                    inset 0 0 0 999px var(--md-pulse-fill, transparent);
      }
    }
    /* Arrival flash for a jump-to-line. Reuses the change-pulse keyframes and the
       same green/blue vocabulary (exact = added, anchor = deletion) plus a neutral
       slate for non-diff navigation, so a jump is visible and its colour says why. */
    .md-landing-pulse {
      border-radius: 4px;
      animation: md-change-pulse-kf 3000ms ease-in-out 3;
      will-change: box-shadow;
    }
    .md-landing-pulse--exact {
      --md-cp-tint: rgba(34, 197, 94, 0.34);
      --md-cp-accent: #16a34a;
      --md-cp-outline: rgba(22, 163, 74, 0.55);
    }
    .md-landing-pulse--anchor {
      --md-cp-tint: rgba(37, 99, 235, 0.30);
      --md-cp-accent: #2563eb;
      --md-cp-outline: rgba(37, 99, 235, 0.55);
    }
    .md-landing-pulse--neutral {
      --md-cp-tint: rgba(100, 116, 139, 0.28);
      --md-cp-accent: #64748b;
      --md-cp-outline: rgba(100, 116, 139, 0.55);
    }
    /* A landed row flashes as one band: no outline round each of its cells,
       and the accent on the first only. Its cells flash by the cells' own
       keyframes (above), which keep a change's mark drawn. */
    .md-viewer-body :is(td, th).md-landing-pulse { border-radius: 0; animation-name: md-cell-change-pulse-kf; }
    .md-viewer-body :is(td, th).md-landing-pulse--exact { --md-land-tint: rgba(34, 197, 94, 0.34); --md-land-accent: #16a34a; }
    .md-viewer-body :is(td, th).md-landing-pulse--anchor { --md-land-tint: rgba(37, 99, 235, 0.30); --md-land-accent: #2563eb; }
    .md-viewer-body :is(td, th).md-landing-pulse--neutral { --md-land-tint: rgba(100, 116, 139, 0.28); --md-land-accent: #64748b; }
    .md-viewer-body :is(td, th).md-landing-pulse:not(:first-child) { --md-land-accent: transparent; }
    @media (prefers-reduced-motion: reduce) {
      .md-landing-pulse {
        animation: none;
        box-shadow: inset 2px 0 0 var(--md-cp-accent),
                    inset 0 0 0 999px var(--md-cp-tint);
      }
      .md-viewer-body :is(td, th).md-landing-pulse {
        animation: none;
        box-shadow: var(--md-change-edges, inset 0 0 transparent),
                    inset 2px 0 0 var(--md-land-accent, transparent),
                    inset 0 0 0 999px var(--md-land-tint, transparent);
      }
    }
    .md-bottom-spacer {
      height: var(--md-bottom-spacer-height, 0px);
      pointer-events: none;
    }
    /* While the viewer owns a drag, the native selection must not compete. */
    .md-spread-layout.md-vdrag { user-select: none; cursor: text; }
    /* Current spread / spreads in the document (updateSpreadCount). Secondary
       to the title, so the title's dimmed tone; fixed-width digits so it never
       shifts the buttons as it counts. Clicks fall through to the bar. */
    .md-spread-count {
      color: #9aa1a9;
      font-size: 11px;
      line-height: 14px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      padding: 0 6px;
      pointer-events: none;
      user-select: none;
    }
    .vb-shell.vb-full:not(.hidden) .md-spread-count { font-size: 12px; line-height: 15px; }
    /* The runbook choice, in the card that sent: a strip below the composer,
       with the composer's own buttons, while the composer's actions hide. */
    .md-runbook-notice {
      margin: 6px 0 2px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(250, 204, 21, 0.12);
      border: 1px solid rgba(250, 204, 21, 0.45);
      font-size: 13px;
      line-height: 1.4;
    }
    .md-runbook-notice .md-runbook-text { margin-bottom: 6px; }
    .md-runbook-notice .cu-actions { margin: 0; }
    .md-runbook-notice-spacer { margin: 6px 0 2px; }
    .md-comment-card {
      margin: 8px 0 12px;
      padding: 9px 10px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background-color: var(--md-panel);
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
      transition: background-color 200ms ease;
    }
    /* Comment drafts: the thread-card family with the amber draft accent —
       pending items are threads that haven't been sent yet. */
    .md-queued-comment-card {
      margin: 8px 0 12px;
      padding: 8px 10px;
      border: 1px solid #cbd5e1;
      border-left: 2px solid rgba(217, 119, 6, 0.8);
      border-radius: 8px;
      background-color: var(--md-panel);
      font-size: 0.8em;
      cursor: pointer;
      transition: background-color 200ms ease;
    }
    .md-queued-comment-card:hover {
      background-color: var(--md-block);
    }
    .md-queued-comment-head {
      display: flex;
      align-items: baseline;
      gap: 8px;
      margin-bottom: 2px;
    }
    .md-queued-comment-label {
      font-weight: 600;
      font-size: 11px;
      color: #92610a;
    }
    .md-queued-comment-x {
      margin-left: auto;
      font-size: 11px;
      color: #64748b;
      background: none;
      border: none;
      cursor: pointer;
      padding: 0;
    }
    .md-queued-comment-x:hover {
      color: #b91c1c;
    }
    .md-queued-comment-body {
      color: #111827;
      line-height: 1.45;
      white-space: pre-wrap;
    }
    /* Thread layer: expanded cards and collapsed disclosure lines, inserted
       into the article flow after their anchored blocks (both spread pages). */
    .md-thread-card {
      margin: 8px 0 12px;
      padding: 8px 10px;
      border: 1px solid #cbd5e1;
      border-left: 2px solid #94a3b8;
      border-radius: 8px;
      background-color: var(--md-panel);
      font-size: 0.8em;
      transition: background-color 200ms ease;
    }
    /* Every open card folds to its one-line row on click, so the whole card
       affords. */
    .md-thread-card { cursor: pointer; }
    .md-thread-card .md-thread-reply { cursor: auto; }
    .md-thread-card.waiting { border-left-color: #94a3b8; }
    /* Answered (the class keeps the old name): history, no turn. Grey. */
    .md-thread-card.resolved {
      border-left-color: #94a3b8;
      opacity: 0.78;
    }
    /* Progress, localized: while the agent is working (the renderer sets
       body.agent-working from live PTY output — the CLI's own spinner keeps it
       live through the turn), the open comments it hasn't answered breathe their
       accent — the resting waiting row, or the card when clicked open.
       A low-profile "being worked on" cue that shows only when something
       is actually pending: it clears when the agent replies (the card re-renders
       without .waiting) or when output goes quiet (the class drops). The swing
       is wide (slate-400 to slate-800, plus an edge line at peak): a 2px border
       needs a large luminance delta to register in peripheral vision while the
       eye is reading elsewhere. */
    @keyframes md-thread-working {
      0%, 100% { border-left-color: #94a3b8; box-shadow: -1.5px 0 0 rgba(30, 41, 59, 0); }
      50%      { border-left-color: #1e293b; box-shadow: -1.5px 0 0 rgba(30, 41, 59, 0.5); }
    }
    body.agent-working .md-thread-card.waiting,
    body.agent-working .md-thread-waiting-line {
      animation: md-thread-working 1.6s ease-in-out infinite;
    }
    /* Sent edits awaiting the agent pulse the same way, so edit and comment read
       consistently. The seal / structural sent-diff box breathes its whole border
       (its only accent) over the same slate range, as a ring instead of a left bar. */
    @keyframes md-edit-working {
      0%, 100% { border-color: #94a3b8; box-shadow: 0 0 0 1px rgba(30, 41, 59, 0); }
      50%      { border-color: #1e293b; box-shadow: 0 0 0 1px rgba(30, 41, 59, 0.5); }
    }
    body.agent-working .md-viewer-body .md-sealed.md-await-agent:not(td, th),
    body.agent-working .md-pending-diff.sent.md-await-agent {
      animation: md-edit-working 1.6s ease-in-out infinite;
    }
    .md-thread-head {
      display: flex;
      align-items: baseline;
      gap: 8px;
      margin-bottom: 2px;
    }
    .md-thread-pill {
      font-size: 10px;
      color: #64748b;
      border: 1px solid #cbd5e1;
      border-radius: 999px;
      padding: 0 6px;
      white-space: nowrap;
    }
    .md-thread-pill.lost {
      color: #b45309;
      border-color: #f59e0b;
    }
    .md-thread-fold {
      margin-left: auto;
      font-size: 11px;
      color: #64748b;
      background: none;
      border: none;
      cursor: pointer;
      padding: 0;
    }
    .md-thread-fold:hover {
      color: #334155;
      text-decoration: underline;
    }
    .md-thread-msg {
      margin: 3px 0;
      line-height: 1.45;
      white-space: pre-wrap;
    }
    /* A hairline between consecutive messages marks where one ends — with "you"
       gone, this is what separates two of your messages in a row, or your reply
       right after a multi-line agent message. The agent label still carries who. */
    .md-thread-msg + .md-thread-msg {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(100, 116, 139, 0.12);
    }
    .md-thread-msg .who {
      color: #64748b;
      font-weight: 600;
      margin-right: 6px;
    }
    /* The words a message was about, once the passage changed under its
       thread: grey, set off as a quote, the words since gone struck. Three
       lines until clicked open. */
    .md-thread-quote {
      margin: 0 0 4px;
      padding-left: 8px;
      border-left: 2px solid #cbd5e1;
      color: #64748b;
      white-space: normal;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .md-thread-quote.open {
      display: block;
      -webkit-line-clamp: unset;
    }
    .md-thread-quote del {
      text-decoration: line-through;
      text-decoration-color: rgba(100, 116, 139, 0.7);
      color: #94a3b8;
    }
    /* The agent took the thread to the terminal: the way to that passage,
       in place of words it would otherwise say twice. */
    .md-thread-via {
      font: inherit;
      color: #1d4ed8;
      background: none;
      border: 0;
      padding: 0;
      cursor: pointer;
      text-decoration: underline;
      text-decoration-color: rgba(29, 78, 216, 0.35);
      text-underline-offset: 2px;
    }
    .md-thread-via:hover { text-decoration-color: currentColor; }
    /* Not a way yet: the thread has no number, or the agent has still to
       print what the row leads to (md-thread-via-coming). */
    span.md-thread-via {
      color: #64748b;
      text-decoration: none;
      cursor: default;
    }
    /* A thread shown from its reference in the terminal. */
    @keyframes md-thread-shown-kf {
      0%, 55% { background-color: rgba(29, 78, 216, 0.14); }
      100% { background-color: transparent; }
    }
    .md-thread-shown { animation: md-thread-shown-kf 1.6s ease-out; }
    @media (prefers-reduced-motion: reduce) {
      .md-thread-shown { animation: none; outline: 2px solid rgba(29, 78, 216, 0.4); }
    }
    .md-thread-actions {
      margin-top: 6px;
      display: flex;
      gap: 12px;
    }
    .md-thread-actions button {
      font-size: 11px;
      color: #475569;
      background: none;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .md-thread-actions button:hover {
      background-color: var(--md-block);
    }
    .md-thread-reply {
      margin-top: 6px;
    }
    /* The reply composer lives in one article copy; this stands in for it in
       the other so both copies keep the same height (see openThreadReply). */
    .md-thread-reply-spacer {
      margin-top: 6px;
      pointer-events: none;
    }
    /* Keep-together blank: pushes a thread card or row that would straddle a
       page top down to that page (seatKeepBoxesBelowTop). The previous page
       ends early, the way a book leaves a tail blank rather than cut a figure. */
    .md-keep-spacer {
      margin: 0;
      pointer-events: none;
    }
    /* Resting annotation row — one low-profile bordered line standing in for a
       comment thread or an edit's note. Detail and actions reveal on click; the
       row never fills (a fill reads as an inserted code/callout block). The
       left-accent carries type: slate comment, green edit, amber unsent draft.
       Text truncates to the line via .md-anno-text. */
    .md-thread-resolved-line,
    .md-thread-waiting-line,
    .md-pending-note-mark,
    .md-thread-draft-mark,
    .md-queued-comment-mark {
      display: flex;
      align-items: center;
      gap: 6px;
      width: auto;
      margin: 6px 0 10px;
      padding: 3px 9px;
      font-size: 0.74em;
      line-height: 1.5;
      color: #475569;
      background: none;
      border: 1px solid #d5dbe2;
      border-left: 2px solid #94a3b8;
      border-radius: 6px;
      cursor: pointer;
      overflow: hidden;
      white-space: nowrap;
    }
    .md-anno-text {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .md-thread-resolved-line:hover,
    .md-thread-waiting-line:hover,
    .md-pending-note-mark:hover,
    .md-queued-comment-mark:hover {
      color: #334155;
      background-color: var(--md-block);
    }
    /* Resolved history: the agent finished, so it carries no turn — quiet,
       newest first, one line per thread. Folded, only the newest line shows,
       with the count of the rest as its tail. The work itself is already
       visible as the document change. */
    /* The resolved group sits in from the block, leaving a gutter for its fold
       caret — so the caret costs no row and never moves, it only flips. */
    .md-resolved-item { margin-left: 18px; }
    /* overflow:visible so the gutter caret isn't clipped away by the row's own
       overflow:hidden — the text span does its own truncating, so the row has no
       need to clip. */
    .md-resolved-first { position: relative; overflow: visible; }
    .md-resolved-caret {
      position: absolute;
      left: -17px;
      top: 50%;
      transform: translateY(-50%);
      width: 14px;
      padding: 0;
      font-size: 9px;
      line-height: 1;
      color: #94a3b8;
      background: none;
      border: none;
      cursor: pointer;
      opacity: 0.75;
    }
    .md-resolved-caret:hover { color: #475569; opacity: 1; }
    /* On a card (the newest thread opened) the caret sits by the first line,
       where the eye starts, rather than mid-card. */
    .md-thread-card.md-resolved-first > .md-resolved-caret { top: 17px; transform: none; }
    /* The count of folded threads, on the newest line's tail: the line opens
       its own thread, the tail unfolds the rest. */
    .md-resolved-more { flex: none; color: #94a3b8; font-size: 0.92em; }
    .md-resolved-more:hover { color: #475569; text-decoration: underline; }
    /* One resolved thread behind the count: your opening ask, indented under the
       header that revealed it. Grey like its header — finished, no turn. */
    .md-thread-resolved-line {
      border-left-color: #cbd5e1;
      color: #64748b;
      opacity: 0.9;
    }
    .md-thread-resolved-line:hover { opacity: 1; }
    .md-thread-resolved-line del,
    .md-thread-waiting-line del { opacity: 0.7; }
    .md-anno-edit { flex: none; opacity: 0.6; }
    /* The agent label rides INSIDE the truncating text, so it spaces itself
       rather than leaning on the row's flex gap. */
    .md-anno-who { color: #64748b; font-weight: 600; }
    .md-anno-text .md-anno-who { margin-right: 5px; }
    .md-anno-text .md-anno-who--after { margin-left: 10px; }
    /* A sent, un-answered edit seals its block: the amber border is the whole lock
       signal (no "awaiting" chip — the color is the turn). In-place editing is
       disabled there; notes and comments stay open. */
    .md-viewer-body .md-sealed:not(td, th) {
      border: 1.5px solid rgba(100, 116, 139, 0.55);
      background: rgba(100, 116, 139, 0.05);
      border-radius: 6px;
      padding: 3px 9px;
      margin-left: -10px;
      margin-right: -10px;
    }
    /* A table's cells carry its padding and it is as wide as the page, so the
       seal's outdent would only slide it left: it keeps its place, and the
       border and tint are the seal. */
    .md-viewer-body table.md-sealed {
      margin-left: 0;
      margin-right: 0;
    }
    /* In a table, a cell with something of yours waiting on it wears a
       sheet's mark in its corner: yellowish while that is still queued, gray
       once it is sent. One mark in two colours, so a Send changes a cell's
       colour and nothing else. A sent edit's cell is sealed as well (it takes
       no edit until the agent has answered); the gray mark is all of the seal
       that shows, where a block's is a border. While the agent works the gray
       breathes over the range the waiting rows do. */
    @property --md-cell-mark { syntax: '<color>'; inherits: false; initial-value: transparent; }
    .md-viewer-body :is(td, th):is(.md-cell-waiting, .md-cell-sent) {
      background-image: linear-gradient(to bottom left, var(--md-cell-mark) 50%, transparent 50%);
      background-position: top right;
      background-size: 10px 10px;
      background-repeat: no-repeat;
    }
    .md-viewer-body :is(td, th).md-cell-sent { --md-cell-mark: #64748b; }
    /* Declared after: a cell with both shows what is yours to act on, which
       is what is still to send. */
    .md-viewer-body :is(td, th).md-cell-waiting { --md-cell-mark: #d97706; }
    @keyframes md-cell-sent-working {
      0%, 100% { --md-cell-mark: #94a3b8; }
      50%      { --md-cell-mark: #1e293b; }
    }
    body.agent-working .md-viewer-body :is(td, th).md-cell-sent.md-await-agent:not(.md-cell-waiting) {
      animation: md-cell-sent-working 1.6s ease-in-out infinite;
    }
    /* What is said about a cell opens under the cell's row (syncCellGaps):
       the row's cells are padded by its height, a band covers that padding
       from edge to edge so the row reads as opened up, and the notes are laid
       over the band from the cell's column. Shut, they are not shown at all:
       the cell's corner is their collapsed form. */
    .md-viewer-body tr.md-row-gap > :is(td, th) { padding-bottom: calc(6px + var(--md-row-gap, 0px)); }
    .md-viewer-body .md-gap-shut { display: none !important; }
    .md-viewer-body .md-in-gap {
      position: absolute;
      z-index: 2;
      margin: 0 !important;
      box-sizing: border-box;
    }
    .md-viewer-body :is(.md-thread-resolved-line, .md-thread-waiting-line, .md-pending-note-mark, .md-queued-comment-mark).md-in-gap {
      background-color: #fff;
    }
    /* Under its own cell, a row has no need to say which cell it is about. */
    .md-viewer-body .md-in-gap .md-anno-cell { display: none; }
    .md-cell-gap-band {
      position: absolute;
      z-index: 1;
      box-sizing: border-box;
      border-top: 1px solid #d8dee6;
      background-color: var(--md-gap-band, #eef1f5);
    }
    /* Which cell the notes under a row are about. */
    .md-cell-gap-notch {
      position: absolute;
      z-index: 2;
      width: 9px;
      height: 9px;
      box-sizing: border-box;
      border: 1px solid #b6c0cc;
      border-right: 0;
      border-bottom: 0;
      background-color: #fff;
      transform: rotate(45deg);
      pointer-events: none;
    }
    .md-cell-gap-close {
      position: absolute;
      z-index: 2;
      width: 20px;
      height: 20px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: none;
      color: #64748b;
      font: 15px/20px system-ui, sans-serif;
      text-align: center;
      cursor: pointer;
    }
    .md-cell-gap-close:hover { background-color: rgba(100, 116, 139, 0.18); color: #1e293b; }
    /* Editing core: amber pending-edit bars (same gutter idiom as change bars,
       declared after them so pending wins on a block carrying both), and the
       batch pill. */
    /* A caret means typing edits there, so only the editor shows one: it
       blinks in amber, the colour typed text takes. A block armed for a
       comment has none; anything typed goes to the comment. */
    /* Direct editing on the rendered block: the document itself is the
       editing surface. No wash (nothing is being commented on); the amber
       caret and the strip below say this is an edit. */
    .md-viewer-body .md-rendered-editing {
      border-radius: 5px;
      outline: none;
      cursor: text;
      caret-color: #b45309;
    }
    /* A click between two words puts a block caret on the space, the
       terminal's cursor on the cell where the next character goes. Nothing is
       inserted and nothing moves; the first key or caret move returns the bar. */
    .md-viewer-body .md-rendered-editing.md-gap-caret { caret-shape: block; }
    /* At a block's end the native block is a digit wide; draw one a space
       wide instead (markGapCaret in edit-marks.js). */
    .md-viewer-body .md-rendered-editing.md-gap-caret-end { caret-color: transparent; }
    .md-viewer-body .md-rendered-editing.md-gap-caret-end:focus::after {
      content: ''; display: inline-block; vertical-align: text-bottom;
      width: var(--md-space-w, 0.28em); height: var(--md-caret-h, 1.2em);
      margin-right: calc(-1 * var(--md-space-w, 0.28em));
      background: #b45309; animation: md-gap-end-blink 1s steps(1, end) infinite;
    }
    @keyframes md-gap-end-blink { 0% { opacity: 1; } 50% { opacity: 0; } }
    /* In a table the end caret is placed over the end of its cell: as content
       of the table it would be laid out as a row of its own, under the table. */
    .md-viewer-body table.md-rendered-editing { position: relative; }
    .md-viewer-body table.md-rendered-editing.md-gap-caret-end:focus::after { content: none; }
    .md-viewer-body table.md-rendered-editing.md-gap-caret-cell:focus::after {
      content: ''; display: block; position: absolute; margin: 0; pointer-events: none;
      left: var(--md-caret-x, 0); top: var(--md-caret-y, 0);
    }
    /* Over an inline background, a code span's grey, the native block is
       painted under it, out of sight: the block is drawn over the character
       instead, multiplied so the character still shows through it. */
    .md-viewer-body .md-rendered-editing.md-gap-caret-drawn { position: relative; caret-color: transparent; }
    .md-viewer-body .md-rendered-editing.md-gap-caret-drawn:focus::after {
      content: ''; display: block; position: absolute; pointer-events: none;
      left: var(--md-caret-x, 0); top: var(--md-caret-y, 0);
      width: var(--md-caret-w, 0.28em); height: var(--md-caret-h, 1.2em);
      background: #b45309; mix-blend-mode: multiply;
      animation: md-gap-end-blink 1s steps(1, end) infinite;
    }
    /* Over a gap the pointer turns amber: a click there inserts. */
    .md-spread-layout.md-gap-hover .md-viewer-body,
    .md-spread-layout.md-gap-hover .md-viewer-body * {
      cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='24' viewBox='0 0 16 24'%3E%3Cpath d='M5 3h6M8 3v18M5 21h6' stroke='white' stroke-width='4' stroke-linecap='round'/%3E%3Cpath d='M5 3h6M8 3v18M5 21h6' stroke='%23b45309' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") 8 12, text;
    }
    /* Sent-edit / stale-thread fallback box — the source text in the reading
       font, boxed, persisting through the sent (slate) lifecycle. */
    .md-pending-diff {
      margin: 0.7em 0;
      padding: 7px 10px 6px;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background-color: var(--md-block);
      font-size: 0.92em;
      transition: background-color 200ms ease;
    }
    .md-pending-diff.sent {
      opacity: 0.9;
    }
    .md-pending-diff-body {
      white-space: pre-wrap;
      line-height: 1.5;
    }
    .md-pending-diff-body del {
      color: #9f1239;
      background: rgba(244, 63, 94, 0.12);
      text-decoration: line-through;
      border-radius: 3px;
      padding: 0 1px;
    }
    .md-pending-diff-body ins {
      color: #92400e;
      background: rgba(217, 119, 6, 0.16);
      text-decoration: none;
      border-radius: 3px;
      padding: 0 1px;
    }
    .md-pending-diff.sent .md-pending-diff-body ins {
      color: #334155;
      background: rgba(100, 116, 139, 0.16);
    }
    .md-pending-diff-old {
      color: #9f1239;
      background: rgba(244, 63, 94, 0.08);
      text-decoration: line-through;
      white-space: pre-wrap;
    }
    .md-pending-diff-new {
      color: #92400e;
      background: rgba(217, 119, 6, 0.10);
      white-space: pre-wrap;
    }
    .md-pending-diff-ctx {
      color: #475569;
      white-space: pre-wrap;
    }
    .md-pending-diff-actions {
      margin-top: 5px;
      display: flex;
      gap: 12px;
      align-items: baseline;
    }
    .md-pending-diff-actions button {
      font-size: 13px;
      line-height: 1.2;
      color: #475569;
      background: none;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      padding: 1px 7px;
      cursor: pointer;
    }
    .md-pending-diff-actions button:hover {
      background-color: var(--md-panel);
    }
    .md-sent-chip {
      font-size: 10px;
      color: #64748b;
      border: 1px solid #cbd5e1;
      border-radius: 999px;
      padding: 0 7px;
    }
    .md-pending-diff-note {
      margin-top: 4px;
      font-size: 0.9em;
      font-style: italic;
      color: #475569;
    }
    .md-pending-diff-composer {
      margin-top: 6px;
    }
    /* Decorated rendered blocks: the document stays typeset; deleted words
       struck in place, inserted words marked. Amber = pending, slate = sent —
       the inline marks alone carry the state. */
    .md-viewer-body del.md-pending-del,
    .md-viewer-body del.md-sent-del {
      color: #9f1239;
      background: rgba(244, 63, 94, 0.12);
      text-decoration: line-through;
      border-radius: 3px;
      padding: 0 1px;
    }
    .md-viewer-body del.md-sent-del {
      color: #64748b;
      background: rgba(100, 116, 139, 0.14);
    }
    /* Inserted text reads as a track-changes insertion — a colored underline,
       not a solid fill (a fill collides with the comment highlight). Deleted
       is strikethrough above; together they are the universal change pair. */
    .md-viewer-body ins.md-pending-ins {
      color: #b45309;
      background: none;
      text-decoration: underline;
      text-decoration-thickness: 2px;
      text-underline-offset: 2px;
      text-decoration-color: rgba(217, 119, 6, 0.85);
      /* Typed spaces must each render, or the caret sits still on the
         keystroke: a space typed beside an existing one (any word-boundary
         click) collapses under normal white-space and reads as a dead key.
         Matches ins.md-sent-ins; the marks carry every typed space anyway. */
      white-space: pre-wrap;
    }
    .md-viewer-body ins.md-sent-ins {
      color: #475569;
      background: none;
      text-decoration: underline;
      text-decoration-thickness: 2px;
      text-underline-offset: 2px;
      text-decoration-color: rgba(100, 116, 139, 0.7);
      /* a sealed insertion may carry a "\n" break; typed ins text is
         space-normalized, so pre-wrap exposes nothing else */
      white-space: pre-wrap;
    }
    /* An inserted line break in prose: a break atom carrying a real "\n".
       Its own pre-wrap renders the break while the block stays collapsed;
       the pilcrow makes the break visible and struck-able (⌫ removes it as
       one unit). Code blocks carry raw newlines instead — <pre> is already
       honest. */
    .md-viewer-body ins.md-pending-break { white-space: pre-wrap; }
    .md-viewer-body ins.md-pending-break::before {
      content: '¶';
      color: rgba(217, 119, 6, 0.55);
      font-size: 0.82em;
    }
    /* The revealed edit affordance: the same bubble chrome as .md-comment-card,
       so a revealed edit reads like an open comment. Holds the shared composer
       (note textarea + Undo/Send). */
    .md-pending-strip {
      margin: 8px 0 12px;
      padding: 9px 10px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background-color: var(--md-panel);
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
    }
    /* The sent edit's status line stays a light inline chip, not a bubble. */
    .md-pending-strip.sent {
      margin: -0.35em 0 0.8em;
      padding: 0;
      border: none;
      background: none;
      box-shadow: none;
      display: flex;
      align-items: baseline;
      gap: 10px;
    }
    /* The live-edit control is the same inline bubble as a revisit (chrome from
       .md-pending-strip); .md-editing-strip is just a marker for it. */
    /* A long edit run can walk the caret pages away from the block's tail,
       taking the bubble's flow seat off every page. It then pins to the edited
       page's bottom edge as an overlay, so Undo/Send/note stay reachable. */
    .md-editing-strip.pinned {
      position: absolute;
      left: 14px;
      right: 14px;
      bottom: 6px;
      margin: 0;
      z-index: 40;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.18);
    }
    /* Caret in the page's lower half: the pin flips to the top edge so the
       bubble never covers the text being struck. */
    .md-editing-strip.pinned.pinned-top { bottom: auto; top: 6px; }
    /* Edit's note row (green, ties to the edit's change bar) and the unsent
       draft's note row (amber). Layout shared with the resting rows above. */
    .md-pending-note-mark { border-left-color: #1b8d4c; color: #3f6b52; }
    /* A bare edit still rests with a line (full consistency); its empty-note
       prompt reads muted so it doesn't compete with real notes and comments. */
    .md-pending-note-mark.empty .md-anno-text { opacity: 0.55; font-style: italic; }
    /* Which cell of a table an edit's row, or its open strip, is about. */
    .md-anno-cell { flex: none; font-weight: 600; }
    .md-anno-cell::after { content: ' ·'; font-weight: 400; opacity: 0.6; }
    .md-editing-cell {
      margin: 0 0 6px;
      font: 600 12px/1.3 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color: #475569;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .md-queued-comment-mark { border-left-color: rgba(217, 119, 6, 0.85); color: #92610a; }
    .md-queued-comment-mark .md-sent-chip { flex: none; }
    /* A draft from before whose text the document no longer holds: under
       the block that took its place or at the document's end, amber
       (unsent, yours), what it says in full, and Discard. Send all sends it
       as it stands. */
    .md-draft-unplaced {
      margin: 10px 0;
      padding: 6px 10px;
      font-size: 0.8em;
      line-height: 1.5;
      color: #92610a;
      border: 1px solid #d5dbe2;
      border-left: 2px solid rgba(217, 119, 6, 0.85);
      border-radius: 6px;
    }
    .md-draft-unplaced-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      color: #64748b;
    }
    .md-draft-unplaced-head button {
      font: inherit;
      color: inherit;
      background: none;
      border: 1px solid #d5dbe2;
      border-radius: 5px;
      padding: 1px 8px;
      cursor: pointer;
    }
    .md-draft-unplaced .md-anno-text { white-space: pre-wrap; }
    .md-draft-unplaced-quote {
      color: #64748b;
      font-style: italic;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .md-draft-unplaced .md-pending-diff { margin: 6px 0 0; }
    /* A reply typed and clicked away rests inside its card as a draft row, in
       the queued comment's grammar (amber = unsent, yours); click reopens the
       composer, where sending and discarding live. It stands where the Reply
       button was. */
    .md-thread-draft-mark {
      margin: 6px 0 0;
      font-size: 1em;
      border-left-color: rgba(217, 119, 6, 0.85);
      color: #92610a;
      cursor: pointer;
    }
    /* Your own marks are text you revise: a click puts the caret there. */
    .md-viewer-body del.md-pending-del,
    .md-viewer-body ins.md-pending-ins { cursor: text; }
    .md-comment-card-spacer {
      margin: 8px 0 12px;
      pointer-events: none;
    }
    /* The live edit strip's stand-in in the other article copy (same margins
       as .md-pending-strip; height set from the strip). */
    .md-editing-strip-spacer {
      margin: 8px 0 12px;
      pointer-events: none;
    }
    .md-queued-comment-card-spacer {
      margin: 8px 0 12px;
      pointer-events: none;
    }
    /* The composer (textarea + Cancel/Send) is the shared comment-ui widget
       (.cu-composer); md only styles the card wrapper around it. */
    .md-viewer-loading,
    .md-viewer-error {
      padding: 22px 28px;
      color: #64748b;
      font-size: 13px;
    }
    .md-viewer-error {
      color: #b91c1c;
    }
  `;
  document.head.appendChild(style);
}

// What a document in the three columns needs across, with none open to measure:
// a review beside the terminal takes as much, so the terminal is as wide
// beside either (web-column-view.js). Measured on a column with nothing in it,
// put in the page out of sight and taken out again, under the rules a
// document's own is under: its serif is the system's, and so is its width.
function documentColumnRoom() {
  ensureStyles();
  ensureViewStyles();
  const outer = document.createElement('div');
  outer.className = 'vb-md';
  outer.style.cssText = 'position: fixed; inset: 0; visibility: hidden; pointer-events: none;';
  outer.innerHTML = `<div class="md-viewer-scroll ${COLUMN_VIEW_CLASSES}"><div class="md-spread-layout">`
    + '<div class="md-spread-pane primary"><div class="md-page-viewport"><div class="md-viewer-body"></div></div></div></div></div>';
  document.body.appendChild(outer);
  try {
    return columnRoom(outer.querySelector('.md-viewer-body'));
  } finally {
    outer.remove();
  }
}

function createMarkdownViewer({
  readMarkdownFile,
  statMarkdownFile,
  submitMarkdownThreads,
  preflightMarkdownRunbook,
  requestRunbookClone,
  readMarkdownThreads,
  // Writes the document's drafts to its store (main.js md-sync-drafts).
  syncMarkdownDrafts,
  addMarkdownThreadMessage,
  // terminalRefs: reveal(number) shows a reference in the terminal.
  // The terminal, for the document's bar (renderer.js, terminalForViews):
  // state() is what the bar says of it, { comments, pages };
  // next() opens the next comment waiting on it, send() sends them when
  // nothing of the document's goes with them.
  terminalComments,
  // What waits in the document is something else now.
  waitingChanged = () => {},
  terminalRefs,
  // Is the agent in the terminal at work on a turn (main's isWorking)?
  agentWorking = () => false,
  showToast: showAppToast,
  openURL,
  openDocPath,
  openHelp,
  getTerminalMetrics,
  focusTerminal,
  // The shell's terminal, shown beside the document's column (src/terminal-dock.js).
  terminalDock,
  openSearchBar,
  closeSearchBar,
  getSearchState,
  onOpen,
  onClose,
  platform,
} = {}) {
  // The view a document is first shown in: the three columns, where a view
  // fills the window (preload.js, viewsFillWindow). Where a view takes the
  // screen instead (a harness with no preload), no view takes it unasked:
  // the document is first shown on its pages, and the column is the
  // reader's view once they have asked for it.
  function firstView() {
    return typeof window !== 'undefined' && window.pty && window.pty.viewsFillWindow ? 'column' : 'pages';
  }

  const state = {
    shell: null,
    title: null,
    article: null,
    activeTarget: null,
    activeTargetPane: null,
    activeSelection: null,
    activeImage: null,
    copySourceHint: false,
    activeLink: null, // the link a click armed its block on, for the hint
    activeCard: null,
    queuedComments: [],
    liftedQueuedComment: null, // the queued comment whose mark is under the pointer
    // Drafts the store holds that this page cannot draw where they were
    // written: their text is no longer in the document (restoreDrafts).
    unplacedDrafts: [],
    // The open document's drafts in its store: { doc, ids, replyIds }, the
    // draft threads and reply drafts this page holds there (syncDrafts).
    draftCtx: null,
    threadStore: null,
    threadStoreSig: '',
    agentMarks: null, // agentMarks() of the last store read; null until the first after an open
    agentLandTargets: [], // what the agent's writes since the band last moved went to (agentWrote)
    unseenTargets: new Map(), // resolvers survive page flips and DOM rebuilds
    surfacePollInFlight: false,
    threadStoreGen: 0, // bumped on every adoption, so a slower poll never overwrites a newer store
    threadRenderPending: false,
    threadReply: null,
    // Keep-together spacer heights by box key (thread id), so a re-render can
    // put back the blanks above the page top verbatim — the reader's top line
    // must not move because a spacer above it was recomputed.
    keepSpacerByKey: new Map(),
    replyDrafts: new Map(), // thread id → reply text typed and clicked away (rests as a row in the card)
    replyStartedAt: new Map(), // thread id → when its reply draft was begun (unseenRepliesOn)
    drawnDoc: null, // the doc whose blocks the page shows: state.doc runs ahead of it while a render is held
    resolvedExpanded: new Map(), // block anchorId → store turn its resolved history was unfolded to lines in (historyUnfolded)
    expandedThreads: new Map(), // thread id → store turn it was opened from its line into a full card in (openedByHand)
    foldedFresh: new Set(), // thread ids whose new answer was folded by hand (answerShowsCard)
    openQuotes: new Set(), // `thread id:message index` of quotes opened past their three lines (buildThreadQuote)
    cellGaps: new Set(), // table cells (editKey) whose notes were opened under their row by hand
    editing: null, // open block-editor session
    // A user edit is a comment: strike-in-place marks (<del>/<ins>) over the
    // FROZEN rendered block. The document source is never mutated by an edit. The
    // marked overlay is the single source of truth for both the on-screen
    // decoration and the [Edit] envelope, keyed by the block's stable anchorId
    // (stable because the source is frozen). Value: { html, note }.
    blockOverlays: new Map(), // editKey → { anchorId, cell, html, note, threadId }: one per edited block, in a table one per edited cell
    hint: null,
    doc: null,
    spreadLayout: null,
    primaryPane: null,
    secondaryPane: null,
    secondaryArticle: null,
    primarySpacer: null,
    secondarySpacer: null,
    primaryVeil: null,
    secondaryVeil: null,
    // The spread's intended top, before syncSecondaryPane nudges the display up to
    // a whole line. Flips advance THIS (not the nudged scrollTop) so paging forward
    // then back returns to the same page — see setSpreadScroll.
    spreadGridTop: 0,
    filePath: '',
    resolvedPath: '',
    imageRoot: '',
    nextCommentId: 0,
    openToken: 0,
    openRequest: 0, // the latest open() call; an earlier read that lands after it is dropped
    search: {
      isOpen: false,
      query: '',
      matches: [],
      currentIndex: -1,
    },
    sourceText: '',
    changeHighlightBatches: [],
    changeClockTurn: null,
    changeBarRecords: null,
    changeHoverEl: null,
    changeFlashRecords: [],
    changeFlashToken: 0,
    changeFlashTimer: 0,
    changeFlashStartedAt: 0,
    changePulseEls: [],
    landingPulse: null, // { landings, variant } — survives layoutSpread rebuilds by anchor id (and row)
    fileSignature: '',
    fileStatSignature: '',
    fileMtimeMs: null, // when the document on screen was written (editLandedIn)
    pendingRefreshResult: null,
    pendingRefreshBeforeSend: false, // held when a Send went out (sentFromViewer)
    pendingRefreshSignature: '',
    pendingRefreshStatSignature: '',
    refreshPollTimer: null,
    refreshDebounceTimer: null,
    refreshPulseTimer: null,
    refreshPulseStartedAt: 0,
    refreshPulseViewUpdated: true,
    refreshInFlight: false,
    // Embedded-image freshness: path → last observed mtimeMs (null = seen
    // missing), fed by the stat poll; a changed mtime bumps the image's ?v=
    // cache-buster so a regenerated image refetches without an md change.
    imageVersions: new Map(),
    imageRefreshPending: false,
    // The table shown full screen (enterTableFocus), or null: its anchor id,
    // and what the page was at when the view opened.
    tableFocus: null,
    // The document shown full screen in one column (enterColumnFocus), or
    // null: what the page was at when the view opened, and the block held
    // in place until the reader scrolls.
    columnFocus: null,
    // The view the document is shown in when the viewer is shown and when a
    // document is opened: 'column', the three columns, where a document is
    // worked on, or 'pages' (the two columns). It begins as the first view
    // (firstView). It is 'pages' by the reader's hand (the modifier on a
    // bar, the column's button, the size chord: band.toggleFullSize,
    // showPagesFromFullView), and that lasts until the band next rolls up
    // or closes, when it is the first view again (leftPages): so every way
    // into the viewer from the terminal is the three columns. (Until
    // 2026-12-11 it began as the pages and was whichever the reader last
    // chose, across roll-ups and documents.) columnResume is where the
    // column was when the band rolled up from it ({ id, at, token }).
    layout: firstView(),
    columnResume: null,
  };

  const fullscreenViewer = createFullscreenViewer();
  // The chrome of a full-screen view (full-view.js); made with the scroll
  // element it works on.
  let fullView = null;

  // The view that has the screen, a table's or the column's, or null. Either
  // scrolls where the spread turns pages; what the two share asks this, and
  // what is one's alone asks state.tableFocus or state.columnFocus.
  function fullViewState() {
    return state.tableFocus || state.columnFocus;
  }

  // Where the keyboard rests while the viewer has it and no field does. Full
  // screen makes everything outside its element inert, the band's shell
  // included, so under a full-screen view the view's own element takes it;
  // it is inside the shell, and a key from it is still a key from the viewer.
  function focusViewer() {
    const el = fullViewState() ? state.scroll : state.shell;
    try { el.focus({ preventScroll: true }); } catch {}
  }

  // The band's bar is under a view that covers the window, so what it holds
  // for the reader goes into the view's bar while the view is up: the key
  // guide (it moves with the keyboard), the copy button, the button that
  // opens the armed table alone, and the document's name, written there
  // again. They come back when the view is left (barToBand).
  function barToView() {
    const bar = fullView && fullView.bar;
    if (!bar) return;
    if (state.barHint && state.barHint.parentNode !== bar) bar.insertBefore(state.barHint, bar.firstChild);
    if (!bar.querySelector('.md-full-view-title')) {
      const title = document.createElement('span');
      title.className = 'md-full-view-title';
      bar.insertBefore(title, bar.firstChild);
    }
    const before = bar.querySelector('.md-full-view-pages');
    if (state.expandTableBtn) bar.insertBefore(state.expandTableBtn, before);
    if (state.copyBtn) bar.insertBefore(state.copyBtn.button, before);
    syncViewTitle();
    syncBarActions();
  }
  function barToBand() {
    if (!band.barRight) return;
    if (state.barHint) band.barRight.insertBefore(state.barHint, band.barRight.firstChild);
    const view = band.barRight.querySelector('.md-three-columns');
    if (state.expandTableBtn) band.barRight.insertBefore(state.expandTableBtn, view);
    if (state.copyBtn) band.barRight.insertBefore(state.copyBtn.button, view);
    syncBarActions();
  }
  // The name is cut at its start (full-view.js): the mark keeps a path's
  // first slash at its start there.
  function syncViewTitle() {
    const title = fullView && fullView.bar ? fullView.bar.querySelector('.md-full-view-title') : null;
    if (!title) return;
    const text = band.titleEl ? band.titleEl.textContent : '';
    title.textContent = text ? `\u200e${text}` : '';
    title.title = text;
  }
  function setTitle(text) {
    band.setTitle(text);
    syncViewTitle();
  }

  // The app's toasts are drawn on the window, which a full-screen element
  // covers, so there the view shows them.
  function showToast(message, options) {
    if (fullViewState() && fullView) return fullView.toast(message, options);
    return typeof showAppToast === 'function' ? showAppToast(message, options) : null;
  }

  // Chrome (shell, bar, hide/roll-up, sizing, hue, Esc) is the shared band; this
  // viewer only fills the content slot (the spread) + a bar widget (the comment
  // footer). escToHide:false → md drives Esc itself (cancel a card first).
  const band = createViewerBand({
    name: 'md',
    share: 'major',
    bg: 'var(--md-surface)',
    minHeight: 220,
    // Each page ends in a 20px margin the text never enters (.md-spread-pane),
    // so at golden the bar may reach up into it.
    reachAbove: true,
    closeTitle: 'Close markdown viewer',
    escToHide: false,
    focusTerminal,
    onAgentContent: landOnAgentContent,
    getTerminalGrid: () => {
      const m = typeof getTerminalMetrics === 'function' ? getTerminalMetrics() : null;
      if (!m || !Number.isFinite(m.top) || !Number.isFinite(m.height) || !Number.isFinite(m.rows) || m.rows <= 0) return null;
      return { top: m.top, cellHeight: m.height / m.rows };
    },
    // What the bar's hint calls a reveal's view and the band's own page.
    viewNames: () => ({ first: 'three columns', pages: 'two columns' }),
    onShow: ({ byAgent = false, pages = false } = {}) => {
      updateBottomSpacer();
      scheduleSpreadLayout();
      scheduleArticleImageSettle();
      // Shown for the two pages, by hand: they are the reader's until the
      // band next rolls up. Any other reveal is the three columns.
      if (pages) {
        state.layout = 'pages';
        state.columnResume = null;
        return;
      }
      resumeColumn({ keepKeyboard: byAgent || !!state.showKeepsKeyboard });
    },
    // Rolling up takes the doc off screen, so an md-scoped search has nothing to
    // show — close it (clearing its highlights) so Ctrl-F targets the terminal.
    onHide: () => {
      fullscreenViewer.close(false);
      // Rolled up from the column, the band comes back in it where it was
      // (resumeColumn); rolled up from the pages, in it as well, where the
      // left page is: the pages were the reader's until now (state.layout).
      state.columnResume = columnPlaceNow();
      exitFullView({ rearm: false });
      leftPages();
      // Rolling up abandons the transient target/selection (and clears the bar
      // hint with it). Leaves live edits and open composers untouched.
      clearActiveTarget();
      resetCopyModifier();
      if (!state.search.isOpen) return;
      if (typeof closeSearchBar === 'function') closeSearchBar();
      else closeSearch();
    },
    onClose: () => {
      fullscreenViewer.close(false);
      exitFullView({ restore: false });
      leftPages();
      resetCopyModifier();
      teardownMarkdown();
      if (typeof onClose === 'function') onClose();
    },
  });

  const unseen = createUnseenTracker((on) => band.setUnseen(on));
  let unseenRaf = 0;
  function noteUnseen(key, resolve) {
    state.unseenTargets.set(key, resolve);
    unseen.add(key);
    checkUnseenSoon();
  }
  // A refresh held behind the user's open work is content they cannot see
  // yet, like one that lands while the band is rolled up: the bar keeps the
  // unseen hue until it renders, and then until its change has been on screen.
  const HELD_REFRESH_KEY = 'doc:held';
  function noteRefreshHeld() {
    if (!state.unseenTargets.has(HELD_REFRESH_KEY)) noteUnseen(HELD_REFRESH_KEY, () => null);
  }
  function dropRefreshHeld() {
    if (state.unseenTargets.delete(HELD_REFRESH_KEY)) unseen.seen(HELD_REFRESH_KEY);
  }
  function checkUnseenSoon() {
    if (unseenRaf || !state.unseenTargets.size) return;
    unseenRaf = requestAnimationFrame(() => {
      unseenRaf = 0;
      if (!band.isOpen() || document.visibilityState === 'hidden'
          || state.threadRenderPending || state.imageRefreshPending) return;
      for (const [key, resolve] of state.unseenTargets) {
        const shown = [state.article, state.secondaryArticle].some((article) => {
          const pane = article && article.parentElement;
          return pane && elementIsShown(resolve(article), pane.getBoundingClientRect());
        });
        if (shown) { state.unseenTargets.delete(key); unseen.seen(key); }
      }
    });
  }
  document.addEventListener('viewer-band-geometry', (e) => {
    if (e.detail.name === 'md') checkUnseenSoon();
  });
  document.addEventListener('visibilitychange', checkUnseenSoon);
  window.addEventListener('focus', checkUnseenSoon);

  function ensureMounted() {
    if (state.shell) return;
    ensureStyles();
    band.mount();
    band.shell.setAttribute('aria-label', 'Markdown viewer');
    band.shell.setAttribute('tabindex', '-1'); // so state.shell.focus() works

    // The comment/edit key guide is bar chrome, not page flow: a flow slot can
    // land beyond both pages (a block at the right page's bottom puts its slot
    // past the spread, and the counterpart slot belongs to the next spread),
    // and an armed target survives page flips while flow chrome scrolls away
    // with its block. The bar shows the guide exactly while a target is armed.
    if (band.barRight && !band.barRight.querySelector('.md-bar-hint')) {
      const hintEl = document.createElement('span');
      hintEl.className = 'md-bar-hint';
      band.barRight.insertBefore(hintEl, band.barRight.firstChild);
    }
    state.barHint = band.barRight ? band.barRight.querySelector('.md-bar-hint') : null;

    // Where you are, in spreads (updateSpreadCount): bar chrome like the guide,
    // so the pages stay quiet and one count serves both.
    if (band.barRight && !band.barRight.querySelector('.md-spread-count')) {
      const countEl = document.createElement('span');
      countEl.className = 'md-spread-count';
      countEl.hidden = true;
      band.barRight.insertBefore(countEl, state.barHint ? state.barHint.nextSibling : band.barRight.firstChild);
    }
    state.spreadCount = band.barRight ? band.barRight.querySelector('.md-spread-count') : null;

    // The right-side button copies the armed image or the text in copyScope().
    // A modifier-click copies the Markdown source of the armed block or section.
    if (band.barRight && !band.barRight.querySelector('.md-copy-body')) {
      const modClick = (isMac() ? '⌘' : 'Ctrl') + '-click';
      const copyBtn = band.makeCopyBtn(
        'document',
        `Copy without comments: formatted text for Word, Outlook or Teams, and message text (no headings) when pasted as plain text. The whole document, or click a heading first for just its section, a paragraph for just that paragraph. ${modClick}: the markdown source instead, for Reddit or GitHub`,
        (e) => copyDocBody(isFollowModifier(e)),
      );
      copyBtn.button.classList.add('md-copy-body');
      // Pointer events recover modifiers held before the window gained focus;
      // key events below also update a pointer already resting on the button.
      copyBtn.button.addEventListener('pointerenter', handleCopyModifier);
      copyBtn.button.addEventListener('pointermove', handleCopyModifier);
      const expandTableBtn = signViewButton(band.makeBtn('', 'Table only: this table alone, as wide as the window, with the terminal under it (or double-click its header)', () => {
        enterTableFocus(state.activeTarget);
      }), 'table');
      expandTableBtn.classList.add('md-expand-table');
      // The document in one column, full screen: on the armed block, or where
      // the left page is.
      const columnBtn = signViewButton(band.makeBtn('', 'Three columns: the document in one column, with the terminal on both sides (or double-click beside a paragraph)', () => {
        enterColumnFocus(state.activeTarget);
      }), 'column');
      columnBtn.classList.add('md-three-columns');
      // What waits to be sent, as in the full views' bar.
      const barButton = (className, title, onClick) => {
        const btn = band.makeBtn('', title, onClick);
        btn.classList.add(...className.split(' '));
        return btn;
      };
      state.waitingInBand = createWaiting({
        button: barButton,
        classes: { group: 'vb-waiting' },
        onNext: () => stepWaiting(),
        onSend: (options) => { sendFromBar(options); },
        onDiscard: () => discardWaiting(),
        discards: () => discardCount(),
      });
      // In the order the full views' bar has them (src/full-view.js): the
      // view to go to last, in the bar's corner, with the copy button before
      // it, so the two views' buttons to each other are in one place.
      band.barRight.append(state.waitingInBand.el, expandTableBtn, copyBtn.button, columnBtn);
      state.expandTableBtn = expandTableBtn;
      state.copyBtn = copyBtn;
      syncBarActions();
    }

    const scroll = document.createElement('div');
    scroll.className = 'md-viewer-scroll';

    const spreadLayout = document.createElement('div');
    spreadLayout.className = 'md-spread-layout';

    const primaryPane = document.createElement('div');
    primaryPane.className = 'md-spread-pane primary';

    const secondaryPane = document.createElement('div');
    secondaryPane.className = 'md-spread-pane secondary';

    const article = document.createElement('article');
    article.className = 'md-viewer-body';
    const primarySpacer = document.createElement('div');
    primarySpacer.className = 'md-bottom-spacer';

    const secondaryArticle = document.createElement('article');
    secondaryArticle.className = 'md-viewer-body';
    const secondarySpacer = document.createElement('div');
    secondarySpacer.className = 'md-bottom-spacer';

    const primaryViewport = document.createElement('div');
    primaryViewport.className = 'md-page-viewport';
    const secondaryViewport = document.createElement('div');
    secondaryViewport.className = 'md-page-viewport';

    primaryViewport.append(article, primarySpacer);
    secondaryViewport.append(secondaryArticle, secondarySpacer);
    primaryPane.appendChild(primaryViewport);
    secondaryPane.appendChild(secondaryViewport);
    // Recap shades ride the (non-scrolling) outer panes, under the viewport's top.
    // Left page = flip seam (across the page turn); right page = gutter seam
    // (from the facing left page).
    const primaryVeil = document.createElement('div');
    primaryVeil.className = 'md-recap-veil md-recap-flip';
    const secondaryVeil = document.createElement('div');
    secondaryVeil.className = 'md-recap-veil md-recap-gutter';
    primaryPane.appendChild(primaryVeil);
    secondaryPane.appendChild(secondaryVeil);
    spreadLayout.append(primaryPane, secondaryPane);
    scroll.appendChild(spreadLayout);

    band.content.appendChild(scroll);
    spreadLayout.addEventListener('click', handleArticleClick);
    spreadLayout.addEventListener('dblclick', handleArticleDoubleClick);
    spreadLayout.addEventListener('mouseup', handleSelectionMouseup);
    spreadLayout.addEventListener('mousedown', handleVdragDown);
    spreadLayout.addEventListener('mousemove', handleGapHover);
    spreadLayout.addEventListener('mouseleave', () => {
      state.gapHoverPoint = null;
      spreadLayout.classList.remove('md-gap-hover');
    });
    spreadLayout.addEventListener('mouseover', handleChangeBarHover);
    primaryViewport.addEventListener('scroll', handlePrimaryPaneScroll);
    spreadLayout.addEventListener('wheel', handleSpreadWheel, { passive: false });
    band.shell.addEventListener('mousedown', (event) => event.stopPropagation());
    band.shell.addEventListener('dblclick', (event) => event.stopPropagation());
    document.addEventListener('keydown', handleCopyModifier, true);
    document.addEventListener('keyup', handleCopyModifier, true);
    window.addEventListener('blur', resetCopyModifier);
    document.addEventListener('visibilitychange', () => { if (document.hidden) resetCopyModifier(); });
    document.addEventListener('keydown', handleDocumentKeydown, true);
    window.addEventListener('resize', () => {
      updateBottomSpacer();
      scheduleSpreadLayout();
    });
    // Band expand/shrink (2/3 ↔ full) animates the shell height with no window
    // resize event, leaving the bottom trims and the right page's offset stale.
    // Observe the layout — whose size the alignment pass never sets; observing
    // the viewports would loop on their own bottom trims — and re-measure each
    // animation frame while the 200ms height transition runs.
    if (typeof ResizeObserver === 'function') {
      let paneResizeRaf = 0;
      new ResizeObserver(() => {
        if (paneResizeRaf) return;
        paneResizeRaf = requestAnimationFrame(() => {
          paneResizeRaf = 0;
          realignPagesPreservingTop();
        });
      }).observe(spreadLayout);
    }

    state.shell = band.shell;
    state.scroll = scroll;
    fullView = createFullView(scroll, {
      onClose: () => backFromFullView(),
      onBar: (event) => viewBarPressed(event),
      onPages: () => showPagesFromFullView(),
      // The screen was taken away (the window left full screen): all the way
      // out to the pages, which are then what is shown.
      onExit: () => { state.layout = 'pages'; exitFullView({ all: true }); },
      onReattached: () => redrawAfterFullView(),
      onNext: () => stepWaiting(),
      onSend: (options) => { sendFromBar(options); },
      onDiscard: () => discardWaiting(),
      discards: () => discardCount(),
      terminal: terminalDock || null,
    });
    state.spreadLayout = spreadLayout;
    // The viewports are the scrollers ("panes" to the rest of the code); the
    // outer pane divs only carry the page-margin padding.
    state.primaryPane = primaryViewport;
    state.secondaryPane = secondaryViewport;
    state.article = article;
    state.secondaryArticle = secondaryArticle;
    state.primarySpacer = primarySpacer;
    state.secondarySpacer = secondarySpacer;
    state.primaryVeil = primaryVeil;
    state.secondaryVeil = secondaryVeil;
  }

  function updateBottomSpacer() {
    if (!state.primaryPane) return;
    const spacerHeight = Math.max(0, state.primaryPane.clientHeight - 24);
    if (state.primarySpacer) state.primarySpacer.style.height = `${spacerHeight}px`;
    if (state.secondarySpacer) state.secondarySpacer.style.height = `${spacerHeight}px`;
  }

  function getRenderedLineHeight() {
    const computed = state.article ? window.getComputedStyle(state.article) : null;
    return parseFloat(computed && computed.lineHeight) || 24;
  }

  // Two pages while each holds a line of PAGE_LEAST of its measure or more
  // (src/terminal-dock.js), one under that: the layout's width, less its
  // padding and the gap between the pages, halved, against the article's
  // own measure. Null before there is a width to go by.
  function pagesWanted() {
    const layout = state.spreadLayout;
    if (!layout || !state.article || !layout.clientWidth) return null;
    const box = window.getComputedStyle(layout);
    const body = window.getComputedStyle(state.article);
    const measure = parseFloat(body.maxWidth);
    const pads = (parseFloat(body.paddingLeft) || 0) + (parseFloat(body.paddingRight) || 0);
    if (!(measure > pads)) return null;
    const room = (layout.clientWidth - (parseFloat(box.paddingLeft) || 0) - (parseFloat(box.paddingRight) || 0)
      - (parseFloat(box.columnGap) || 0)) / 2;
    return Math.min(measure, room) - pads >= (measure - pads) * PAGE_LEAST ? 2 : 1;
  }
  function onePage() {
    return !!(state.spreadLayout && state.spreadLayout.classList.contains('md-spread-one'));
  }
  // The pages as many as the width wants (pagesWanted). keep: hold the
  // reader's line across the reflow, where the caller does not.
  function fitPages({ keep = true } = {}) {
    if (fullViewState() || !state.spreadLayout) return false;
    const wanted = pagesWanted();
    if (!wanted || (wanted === 1) === onePage()) return false;
    const set = () => state.spreadLayout.classList.toggle('md-spread-one', wanted === 1);
    if (keep) preserveSpreadTopAcross(set);
    else set();
    return true;
  }
  // Pages a turn moves by: a spread's two, or the one.
  function pagesPerTurn() { return onePage() ? 1 : 2; }

  function getSpreadPageAdvance() {
    const paneHeight = state.primaryPane ? state.primaryPane.clientHeight || 0 : 0;
    if (!paneHeight) return 0;

    // Adjacent pages overlap by ~one line so the reader keeps their place across
    // the seam and no line is split there. One line is the floor: the bottom trim
    // can eat up to a line of it and the top nudge can add up to a line back, so a
    // full line designed keeps the actual overlap from ever going negative (which
    // would skip content) while typically repeating just a single line.
    const overlap = Math.min(paneHeight * 0.25, Math.max(20, getRenderedLineHeight()));
    return Math.max(1, paneHeight - overlap);
  }

  // Move the spread to an intended top and remember it as the grid top. The
  // display scrollTop then gets nudged up to a whole line by syncSecondaryPane,
  // but that nudge stays out of spreadGridTop — so the next flip advances from the
  // clean grid position and paging forward then back returns to the same page.
  // (The whole-line nudge and realign-preserve deliberately DON'T come through
  // here; a comment/anchor jump does, re-basing the grid to where it landed.)
  function setSpreadScroll(top) {
    state.spreadGridTop = top;
    if (!state.primaryPane) return;
    if (Math.abs(state.primaryPane.scrollTop - top) < 0.5) syncSecondaryPane();
    else state.primaryPane.scrollTop = top; // fires handlePrimaryPaneScroll → syncSecondaryPane
  }

  // The bar's count: the current spread and the spreads the document takes at
  // this page size. A spread is the unit because a turn moves one. Counted by
  // flipSpread's own arithmetic, so it always says what turning does: current is
  // the turns back to the start plus one, total is current plus the turns ahead.
  // Both change with the band size and window (a taller page holds more, and the
  // reading position survives the resize), and a jump that re-bases the grid can
  // move the total by one. Hidden when the document fits one spread.
  function updateSpreadCount(advance, pageHeight) {
    const el = state.spreadCount;
    if (!el) return;
    const step = pagesPerTurn() * advance;
    if (!(step > 0) || !pageHeight) { el.hidden = true; return; }
    const contentHeight = state.article ? state.article.offsetHeight : 0;
    const from = state.spreadGridTop || 0;
    // Backward flips clamp at 0, so a sub-pixel remainder is not a turn.
    const back = from > 0.5 ? Math.ceil((from - 0.5) / step) : 0;
    // Forward flips stop once a spread's last page reaches the end (reachesEnd).
    const ahead = Math.max(0, Math.ceil((contentHeight - 1 - (step - advance) - pageHeight - from) / step - 1e-6));
    const current = back + 1;
    const total = current + ahead;
    el.hidden = total <= 1;
    const text = `${current} / ${total}`;
    const label = `${onePage() ? 'Page' : 'Spread'} ${current} of ${total}`;
    if (el.textContent !== text) el.textContent = text;
    if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
  }

  // A spread advances only by whole page-flips: 2× the page advance, so the
  // new left page continues from the old right page's bottom, and the same
  // overlap lines that stitch the seam inside a spread repeat across the flip.
  // One page alone advances by itself.
  function flipSpread(direction) {
    if (!state.primaryPane) return;
    if (fullViewState()) { scrollFullView(0, direction, 'page'); return; }
    // Full page height for the advance arithmetic — the bottom trim from the
    // previous alignment pass must not shrink the flip.
    state.primaryPane.style.height = '';
    if (state.secondaryPane) state.secondaryPane.style.height = '';
    const advance = getSpreadPageAdvance();
    const clientH = state.primaryPane.clientHeight;
    // Content height, not scrollHeight — the spacer exists for landing arithmetic,
    // never as page content.
    const contentHeight = state.article ? state.article.offsetHeight : 0;
    // The grid top, NOT the live scrollTop: sync nudges scrollTop up to a whole
    // line for display, and reading that back would compound the nudge every flip
    // (forward + back wouldn't return home).
    const from = state.spreadGridTop || 0;
    const step = pagesPerTurn() * advance;
    // A spread whose last page already reaches the document end is the final one.
    const reachesEnd = (top) => top + (step - advance) + clientH >= contentHeight - 1;

    if (direction > 0) {
      // Already parked on the final spread: nothing ahead, so re-run alignment
      // and stay put.
      if (reachesEnd(from)) { syncSecondaryPane(); return; }
      // Advance a whole spread, staying on the page grid so every seam repeats the
      // same overlap — the flip onto the final spread included. Its right page (and
      // maybe most of its left) may end up empty when little text remains; that's
      // fine. Pulling the spread back to fill the page would force the reader to
      // re-read a screenful and hunt for where the new text actually starts, which
      // costs more than the blank space it hides.
      setSpreadScroll(from + step);
      return;
    }

    // Backward: a whole spread back, clamped at the first page.
    setSpreadScroll(Math.max(0, from - step));
  }

  // Wheel → flips (wheel-turns.js): a trackpad push turns once its travel adds
  // up, with macOS momentum filtered out, and a mouse-wheel notch turns one
  // spread, however slowly the wheel rolls.
  const wheelTurns = createWheelTurns({ turn: (direction) => flipSpread(direction) });
  function handleSpreadWheel(event) {
    // A full-screen view scrolls, by the wheel's own measure; nothing turns.
    if (fullViewState()) {
      if (state.columnFocus) state.columnFocus.hold = null;
      // The frame over and under the column is not the column's to scroll,
      // and a wheel turned there means the column all the same.
      const viewport = state.primaryPane; // the page's viewport, which scrolls
      if (state.columnFocus && viewport && !viewport.contains(event.target)) {
        event.preventDefault();
        viewport.scrollTop += wheelDeltaPx(event, getRenderedLineHeight(), viewport.clientHeight);
      }
      return;
    }
    handlePaneWheelIntent(event);
    event.preventDefault();
    const pageHeight = state.primaryPane ? state.primaryPane.clientHeight : 0;
    const delta = wheelDeltaPx(event, getRenderedLineHeight(), pageHeight);
    wheelTurns.onWheel(delta, event.timeStamp || performance.now());
  }

  let spreadLayoutRaf = 0;
  function scheduleSpreadLayout() {
    if (!state.shell || !band.isOpen()) return;
    if (state.activeTarget || state.activeCard || state.queuedComments.length > 0) return;
    if (spreadLayoutRaf) cancelAnimationFrame(spreadLayoutRaf);
    spreadLayoutRaf = requestAnimationFrame(() => {
      spreadLayoutRaf = 0;
      layoutSpread();
    });
  }

  // Probe the text line box straddling a horizontal edge (y) of a page
  // viewport. Several x positions are tried because the edge may fall over
  // margins, list gutters, or blank space between blocks (→ null: no line is
  // cut there, nothing to align). Guarded for runtimes without
  // caretRangeFromPoint (tests): alignment then no-ops.
  function getLineRectAtEdge(rect, y) {
    const probe = probeLineAtEdge(rect, y);
    return probe ? probe.line : null;
  }

  // The straddling line's rect plus its text node, for callers that need to
  // know which box the line belongs to (the recap shade, the bottom trim).
  // With lineBox, the line counts as straddling y anywhere in its line box
  // (its glyphs plus the leading above and below them), and the result
  // carries that box's top.
  function probeLineAtEdge(rect, y, { lineBox = false } = {}) {
    if (typeof document.caretRangeFromPoint !== 'function') return null;
    const maxLine = getRenderedLineHeight() * 2;
    for (const x of [rect.left + 40, rect.left + rect.width / 2, rect.right - 40]) {
      let range = null;
      try { range = document.caretRangeFromPoint(x, y); } catch { continue; }
      if (!range || !range.startContainer || range.startContainer.nodeType !== Node.TEXT_NODE) continue;
      const node = range.startContainer;
      if (!node.length) continue;
      // Strip/composer chrome carries text too (button labels, notes) — it is
      // apparatus, not a content line, and a pinned strip sits right at the
      // page bottom where this probe runs. Never let it define a page edge.
      if (node.parentElement && node.parentElement.closest
        && node.parentElement.closest('.md-pending-strip, .cu-composer, .md-thread-actions')) continue;
      const probe = document.createRange();
      const start = Math.min(range.startOffset, node.length - 1);
      probe.setStart(node, start);
      probe.setEnd(node, start + 1);
      const line = probe.getClientRects()[0];
      if (!line || line.height <= 0 || line.height > maxLine) continue;
      // caretRangeFromPoint over blank space returns the NEAREST caret, which
      // can be a line far from the edge (e.g. the doc's last line while the
      // probe sits in end-of-document emptiness). Only a line that actually
      // contains the probe y is a straddle; anything else means no line is
      // cut at this edge.
      const lead = lineBox ? Math.max(0, (lineBoxHeight(node, line.height) - line.height) / 2) : 0;
      if (line.top - lead > y + 2 || line.bottom + lead < y - 2) continue;
      return { line, node, range: probe, boxTop: line.top - lead };
    }
    return null;
  }

  // The keep-together box (thread card / resting row) under a page edge, if
  // any. Hit-tested rather than text-probed: the edge may fall in the box's
  // border or padding, where no text line exists.
  function keepBoxAtEdge(rect, y) {
    for (const el of elementsAtEdge(rect, y)) {
      const box = el.closest ? el.closest(KEEP_SELECTOR) : null;
      if (box) return box;
    }
    return null;
  }

  // The elements under a page edge at the probe columns.
  function elementsAtEdge(rect, y) {
    if (typeof document.elementFromPoint !== 'function') return [];
    const found = [];
    for (const x of [rect.left + 40, rect.left + rect.width / 2, rect.right - 40]) {
      let el = null;
      try { el = document.elementFromPoint(x, y); } catch { continue; }
      if (el) found.push(el);
    }
    return found;
  }

  // The top of the outermost block that begins above y but shows none of its
  // text above it: a code block, table row or quote whose first line leaves
  // the page. Ending the page at that line would leave the block's own top
  // (its border, padding and background) behind as an empty box. Null when
  // there is none.
  function emptyBlockTopAbove(article, starts, y) {
    let top = null;
    for (const start of starts) {
      if (!article || start === article || !article.contains(start)) continue;
      for (let el = start; el && el !== article; el = el.parentElement) {
        const elTop = el.getBoundingClientRect().top;
        if (elTop >= y - 0.5) continue; // begins at or below y: nothing of it stays
        const textTop = firstTextTop(el);
        if (textTop == null || textTop < y - 0.5) break; // its text shows: split like text
        if (top == null || elTop < top) top = elTop;
      }
    }
    return top;
  }

  function firstTextTop(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.search(/\S/);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const r = range.getClientRects()[0];
      if (r && r.height > 0) return r.top;
    }
    return null;
  }

  // The tallest box kept whole on a page, by the full page height. A taller
  // one splits on its lines like text.
  function maxKeepBoxHeight(paneH) {
    return paneH - 2 * getRenderedLineHeight();
  }

  function keepBoxOuterTop(box) {
    const mt = parseFloat(window.getComputedStyle(box).marginTop) || 0;
    return box.getBoundingClientRect().top - mt;
  }

  // A page ends on a whole line: if the viewport's bottom edge cuts a line,
  // shrink the viewport so that line falls outside it — the leftover slack
  // reads as bottom margin, which is how books absorb it. The cut goes at the
  // top of the line's box, not of its letters: an inline code chip's
  // background rises above the letters into the leading, and cut at the
  // letters it left a sliver of the next page's chips under the last line.
  // A block with a box of its own (a code block, a table row, a quote) whose
  // first line leaves the page leaves with it, so its empty top is not left
  // behind. Reset to full height before every measurement pass
  // (syncSecondaryPane, flipSpread).
  // A thread card or row is a unit the same way a line is: one cut by the
  // bottom edge ends the page above the box (its margin edge), so no card
  // sliver or headless tail survives at a page bottom. That holds for a box
  // the seating pass moves whole onto the next page. One taller than a page is
  // seated nowhere, so it splits on its lines like text from where it begins:
  // a page ended above it would leave everything of the card down to the next
  // page's top on no page at all.
  function trimPageBottom(viewport) {
    const rect = viewport.getBoundingClientRect();
    let cutTop = null;
    const cut = probeLineAtEdge(rect, rect.bottom - 1, { lineBox: true });
    if (cut && cut.line.bottom > rect.bottom + 0.5) cutTop = cut.boxTop;
    const article = viewport.querySelector('.md-viewer-body');
    const blockTop = cutTop != null
      ? emptyBlockTopAbove(article, [cut.node.parentElement], cutTop)
      : emptyBlockTopAbove(article, elementsAtEdge(rect, rect.bottom - 1), rect.bottom);
    if (blockTop != null && blockTop - rect.top > 80) cutTop = cutTop == null ? blockTop : Math.min(cutTop, blockTop);
    const box = keepBoxAtEdge(rect, rect.bottom - 1);
    if (box && box.getBoundingClientRect().height <= maxKeepBoxHeight(viewport.clientHeight)) {
      const boxRect = box.getBoundingClientRect();
      const outerTop = keepBoxOuterTop(box);
      if (boxRect.bottom > rect.bottom + 0.5 && outerTop < rect.bottom - 0.5 && outerTop - rect.top > 80) {
        cutTop = cutTop == null ? outerTop : Math.min(cutTop, outerTop);
      }
    }
    if (cutTop == null) return;
    // Down to a whole device pixel: a cut between pixels rounds onto the first
    // pixel row of what it excludes (a moved code block's top border).
    const dpr = window.devicePixelRatio || 1;
    const height = Math.floor(cutTop * dpr) / dpr - rect.top;
    if (height > 80) viewport.style.height = `${height}px`;
  }

  // Show the page whose top is at content y `top` on the right-page copy,
  // nudged up to a whole line the way every page top is. Returns the aligned top.
  function showPageOnSecondary(top, left) {
    state.secondaryArticle.style.transform = `translate(${-left}px, ${-top}px)`;
    const rect = state.secondaryPane.getBoundingClientRect();
    const topLine = getLineRectAtEdge(rect, rect.top + 1);
    if (topLine && rect.top - topLine.top > 0.5) {
      top -= rect.top - topLine.top;
      state.secondaryArticle.style.transform = `translate(${-left}px, ${-top}px)`;
    }
    return top;
  }

  // Book-page alignment on every scroll change: pages start on a whole line
  // (top edges nudge ≤1 line, revealing the straddled line — extra overlap
  // never loses content) and end on a whole line (bottom trim). Idempotent:
  // the nudge re-fires the scroll handler, whose second pass measures aligned
  // edges and changes nothing.
  function syncSecondaryPane() {
    if (!state.primaryPane || !state.secondaryPane || !state.secondaryArticle) return;
    if (state.tableFocus) { syncTableFocus(); return; } // no pages to align
    if (state.columnFocus) { syncColumnFocus(); return; }
    syncWaiting();
    syncCellGaps(); // each open cell's notes, under its row, before the pages are measured
    state.primaryPane.style.height = '';
    state.secondaryPane.style.height = '';
    // Cards and rows first: any that would straddle a page top from here down
    // move whole onto that page, so the alignment below measures final content.
    seatKeepBoxesBelowTop();

    // Full-page metrics, captured before any nudge or bottom-trim shrinks them.
    const paneHFull = state.primaryPane.clientHeight;
    const advance = getSpreadPageAdvance();

    const primaryRect = state.primaryPane.getBoundingClientRect();
    const primaryTopLine = getLineRectAtEdge(primaryRect, primaryRect.top + 1);
    if (primaryTopLine && primaryRect.top - primaryTopLine.top > 0.5) {
      state.primaryPane.scrollTop -= primaryRect.top - primaryTopLine.top;
    }

    const nextLeft = state.primaryPane.scrollLeft || 0;
    state.secondaryPane.scrollTop = 0;
    state.secondaryPane.scrollLeft = 0;
    const one = onePage();

    // The left page's flip seam repeats what the previous spread's right page
    // ended on. That page's own top nudge and bottom trim set where it ended,
    // so lay the previous spread out on the right-page copy and read it there,
    // before the copy takes this spread's right page. The very first page is
    // the document's real start, not a repeat, so it carries no flip shade.
    // One page alone: the page before it, on the copy shown over it for as
    // long as this takes, which no frame sees.
    let previousBottom = null;
    if (state.spreadGridTop > 1) {
      const copy = state.secondaryPane.parentElement;
      if (one) copy.style.display = 'block';
      const previousLeftTop = showPageOnSecondary(state.spreadGridTop - pagesPerTurn() * advance, nextLeft);
      const previousRightTop = one ? previousLeftTop : showPageOnSecondary(previousLeftTop + advance, nextLeft);
      trimPageBottom(state.secondaryPane);
      previousBottom = previousRightTop + state.secondaryPane.clientHeight;
      state.secondaryPane.style.height = '';
      if (one) copy.style.display = '';
    }

    const nextTop = one ? null : showPageOnSecondary(state.primaryPane.scrollTop + advance, nextLeft);

    trimPageBottom(state.primaryPane);
    if (!one) trimPageBottom(state.secondaryPane);

    // Recap shades: each covers the lines its page repeats from the page before
    // it, down to where fresh text begins. Both repeats are measured, in content
    // coordinates, from where the page before visibly ended to where this page
    // begins: the right page's from the left page's visible bottom, the left
    // page's from the previous spread's right page (above).
    const seamTop = state.primaryPane.scrollTop;
    const gutterOverlap = one ? 0 : Math.max(0, (seamTop + state.primaryPane.clientHeight) - nextTop);
    const flipOverlap = previousBottom == null ? 0 : Math.max(0, previousBottom - seamTop);
    const lineH = getRenderedLineHeight();
    placeRecapShade(state.secondaryVeil, state.secondaryPane, gutterOverlap, lineH);
    placeRecapShade(state.primaryVeil, state.primaryPane, flipOverlap, lineH);
    updateSpreadCount(advance, paneHFull);
    checkUnseenSoon();
  }

  // ── Keep-together for the comment apparatus ────────────────────────────
  // A thread card or resting row is read as one unit (its messages, its Reply,
  // its composer), so unlike a paragraph it must not be split by a page edge.
  // Pages are windows on the grid gridTop + k·advance; a box that would
  // straddle a page top gets a blank spacer before it (in both article copies)
  // pushing its margin edge onto that page top. The page before ends early
  // (trimPageBottom cuts above the box), the way a book leaves a tail blank
  // rather than cut a figure.
  //
  // The grid is viewport-anchored (it re-bases on landings, fits and live
  // updates above), so seating is a function of the CURRENT grid, computed
  // from the page top downward. Boxes above the page top keep whatever spacer
  // they last got: recomputing them against a moved grid would shift the
  // reader's top line, and the top-preserving relayout would then move the
  // grid again — the two never settle. Their heights are remembered by box
  // key so a full re-render restores them verbatim; they re-seat when the
  // reader flips back onto them. A box taller than a page splits on its lines
  // like text. The card hosting an open reply composer is fitted onto its
  // page by scroll (like the comment bubble) rather than seated, so growing
  // the reply never throws the card onto another page mid-typing.
  const KEEP_SELECTOR = '.md-thread-card, .md-thread-resolved-line, .md-thread-waiting-line';

  function keepKeyOf(el) {
    return el && el.getAttribute ? (el.getAttribute('data-md-keep-key') || '') : '';
  }

  function stampKeepKey(el, key) {
    if (el && el.setAttribute && key) el.setAttribute('data-md-keep-key', key);
    return el;
  }

  function keepSpacerOf(box) {
    const prev = box.previousElementSibling;
    return prev && prev.classList.contains('md-keep-spacer') ? prev : null;
  }

  // A cell's note lies in the gap under its row, not in the flow: a spacer
  // before it would stand under the table. What moves it onto the next page
  // is a lead inside the gap, which the gap pass reads from the same record
  // (cellGapLead), so both copies take it at once.
  function isCellNote(box) {
    return !!box && box.hasAttribute('data-md-cell');
  }

  function setKeepSpacer(box, height) {
    if (!box) return;
    let spacer = keepSpacerOf(box);
    if (isCellNote(box)) height = 0;
    if (!(height > 0.5)) { if (spacer) spacer.remove(); return; }
    if (!spacer) {
      spacer = document.createElement('div');
      spacer.className = 'md-keep-spacer';
      // Same flow chain as the box, so later insertions after the block
      // (queued marks) still land after the box, not between spacer and box.
      const anchorId = box.getAttribute('data-md-comment-anchor-id');
      if (anchorId) spacer.setAttribute('data-md-comment-anchor-id', anchorId);
      box.insertAdjacentElement('beforebegin', spacer);
    }
    spacer.style.height = `${height}px`;
  }

  function counterpartKeepBox(box) {
    const key = keepKeyOf(box);
    if (!key) return null;
    const other = isInSecondaryPane(box) ? state.article : state.secondaryArticle;
    return other ? other.querySelector(`[data-md-keep-key="${escapeSelectorValue(key)}"]`) : null;
  }

  // After a thread-layer render: put back every remembered spacer, in both
  // copies, before anything measures the page top.
  function restoreKeepSpacers() {
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article) continue;
      for (const box of article.querySelectorAll(KEEP_SELECTOR)) {
        const key = keepKeyOf(box);
        if (key) setKeepSpacer(box, state.keepSpacerByKey.get(key) || 0);
      }
    }
  }

  // The floor the seating pass works down from: the page top, or the top of an
  // open composer's card when one is being fitted — the comment card, or the
  // thread card hosting an open reply. Both articles lay out the same content,
  // so either copy measures the same offset. With a card open on each, the
  // lower one is the floor: a box between them still moves that one.
  function keepSeatFloor(gridTop, replyCard) {
    let top = gridTop;
    const consider = (el) => {
      if (!el) return;
      const article = isInSecondaryPane(el) ? state.secondaryArticle : state.article;
      if (!article) return;
      const value = el.getBoundingClientRect().top - article.getBoundingClientRect().top;
      if (value > top) top = value;
    };
    if (state.activeCard) consider(state.activeCard.card);
    consider(replyCard);
    return top;
  }

  function seatKeepBoxesBelowTop() {
    if (!state.primaryPane || !state.article) return;
    const paneH = state.primaryPane.clientHeight || 0;
    const advance = getSpreadPageAdvance();
    if (!paneH || !advance) return;
    const maxKeep = maxKeepBoxHeight(paneH); // taller boxes split on their lines
    const gridTop = state.spreadGridTop || 0;
    const replyCard = state.threadReply && state.threadReply.root && state.threadReply.root.closest
      ? state.threadReply.root.closest(KEEP_SELECTOR) : null;
    const replyKey = replyCard ? keepKeyOf(replyCard) : '';
    // Content coordinates: the article's border edge is the scroller's origin,
    // and stays put while spacers change the article's height below.
    const articleTop = state.article.getBoundingClientRect().top;
    // An open composer is held on its page by scroll, so the grid moves with
    // what the user types — and a box ABOVE it seats off that same grid, so
    // its spacer grows by exactly what the fit just scrolled and the card
    // never gains a pixel. Fit and seat then chase each other forever: the
    // card walks off the page as you type, or flips between two seatings on
    // alternate keystrokes. Boxes above the fitted card are therefore frozen
    // at their last seat, the same rule (and the same reason) as boxes above
    // the page top; closing the composer re-seats everything.
    const seatFloor = keepSeatFloor(gridTop, replyCard);
    const measure = (box) => {
      const rect = box.getBoundingClientRect();
      const marginTop = parseFloat(window.getComputedStyle(box).marginTop) || 0;
      return { top: rect.top - articleTop, bottom: rect.bottom - articleTop, height: rect.height, marginTop };
    };
    const boxes = Array.from(state.article.querySelectorAll(KEEP_SELECTOR));
    // A cell's notes are on the page at their rows, not where the document
    // has them: every box is taken in the order it is seen, since seating one
    // moves all that are below it.
    if (boxes.some(isCellNote)) {
      const tops = new Map(boxes.map((box) => [box, box.getBoundingClientRect().top]));
      boxes.sort((a, b) => tops.get(a) - tops.get(b));
    }
    for (const box of boxes) {
      const key = keepKeyOf(box);
      if (!key || key === replyKey) continue;
      if (isCellNote(box)) {
        if (!box.classList.contains('md-in-gap')) { state.keepSpacerByKey.delete(key); continue; } // shut
        const lead = state.keepSpacerByKey.get(key) || 0;
        const at = measure(box);
        if (at.bottom <= seatFloor + 0.5) continue;
        const naturalTop = at.top - lead;
        let led = 0;
        if (at.height > 0 && at.height <= maxKeep) {
          const pageTop = gridTop + (Math.floor((naturalTop - gridTop) / advance) + 1) * advance;
          if (pageTop > naturalTop + 0.5 && pageTop < naturalTop + at.height - 0.5) led = pageTop - naturalTop + CELL_GAP.top;
        }
        if (Math.abs(led - lead) >= 0.5) {
          if (led > 0.5) state.keepSpacerByKey.set(key, led);
          else state.keepSpacerByKey.delete(key);
          relayCellGaps();
        }
        continue;
      }
      let m = measure(box);
      if (m.bottom <= seatFloor + 0.5) continue; // above the page top (or the fitted card): left as last seated
      const spacer = keepSpacerOf(box);
      if (spacer) {
        // A spacer separates margins that otherwise collapse together. Merely
        // subtracting its height leaves that extra gap in the "natural" top,
        // so a row near the seam alternately gains/loses its spacer on each
        // edit. Measure with the empty spacer collapsed through, then restore
        // its final height in this same pass (without replacing the node).
        spacer.style.height = '0px';
        m = measure(box);
      }
      const counterpart = counterpartKeepBox(box);
      let want = 0;
      if (m.height > 0 && m.height <= maxKeep) {
        // Where the box sits without its spacer, and the first page top below
        // that natural top. Straddling it means the box moves onto that page.
        const naturalTop = m.top;
        const naturalBottom = m.bottom;
        const pageTop = gridTop + (Math.floor((naturalTop - gridTop) / advance) + 1) * advance;
        if (pageTop > naturalTop + 0.5 && pageTop < naturalBottom - 0.5) {
          want = pageTop - (naturalTop - m.marginTop);
        }
      }
      if (spacer || want > 0.5) {
        setKeepSpacer(box, want);
        if (want > 0.5) {
          // The spacer un-collapses the margins around the box; correct once
          // from the measured landing so the margin edge sits on the page top.
          m = measure(box);
          const pageTop = gridTop + Math.round((m.top - m.marginTop - gridTop) / advance) * advance;
          const err = pageTop - (m.top - m.marginTop);
          if (Math.abs(err) >= 0.5) { want += err; setKeepSpacer(box, want); }
        }
        setKeepSpacer(counterpart, want);
      }
      if (want > 0.5) state.keepSpacerByKey.set(key, want);
      else state.keepSpacerByKey.delete(key);
    }
  }

  const MD_PANE_PAD_TOP = 18; // keep in sync with --md-pane-pad-top
  const MD_SHADE_TOP = 8;     // keep in sync with .md-recap-veil top (sheet inset + its edge)
  // Shade the recap from the sheet's top edge down to the boundary between the
  // last repeated line and the first fresh one: the line boxes meet there, so the
  // shade's edge falls in the middle of the gap between the two lines and never
  // slices through text. Hidden when nothing meaningful is repeated (overlap
  // under ~a quarter line — e.g. the very first page, or a seam that landed flush).
  // Lines are measured by their own block's line height, not the body's: a
  // table's lines are smaller, and one repeated table line is shorter than a
  // body line.
  function placeRecapShade(veil, viewport, overlapPx, lineH) {
    if (!veil) return;
    if ((overlapPx || 0) <= Math.max(4, lineH * 0.25)) { veil.style.display = 'none'; return; }
    const rect = viewport.getBoundingClientRect();
    // (A probed line is a single-glyph rect, so use its top as the line's top
    // edge; a line box bottom is one of its block's line heights below its top.)
    let boundaryTop = null; // fresh line's top == last repeated line's bottom, rel. to viewport
    let lastH = lineH;      // line height of the last repeated line, once known
    const probe = probeLineAtEdge(rect, rect.top + overlapPx);
    let straddled = probe ? probe.line : null;
    // A keep-together box never straddles a page top, and the page before it
    // was trimmed above it — so a box that begins on this page is fresh even
    // when its first line sits inside the designed overlap. The repeat, if
    // any, ends above the box.
    const probedBox = probe && probe.node.parentElement && probe.node.parentElement.closest
      ? probe.node.parentElement.closest(KEEP_SELECTOR) : null;
    if (probedBox && keepBoxOuterTop(probedBox) >= rect.top - 1) {
      straddled = null;
      overlapPx = Math.min(overlapPx, keepBoxOuterTop(probedBox) - rect.top);
    }
    if (straddled) {
      // The overlap depth lands on a line. Round to the nearer line edge: a line
      // more than half inside the overlap is (mostly) a repeat, so hug its bottom;
      // otherwise it's fresh, so hug its top (the last repeated line's bottom).
      // Always flooring to the top dropped a last line that a whole-line nudge left
      // mostly repeated — the "repeat separator missed the last line" bug, worst on
      // the flip seam where the nudge pushes the overlap past a full line.
      const h = lineBoxHeight(probe.node, lineH);
      const lineTop = straddled.top - rect.top;
      if (overlapPx - lineTop > h * 0.5) {
        boundaryTop = lineTop + h; // this straddled line is itself a repeat
        lastH = h;
      } else {
        boundaryTop = lineTop;
        // Unless a paragraph margin sits just above it: then this line is a fresh
        // paragraph, and the last repeated line is above the margin — hug that instead
        // of floating over the margin. (Skip for the page's own first line.)
        if (boundaryTop > h) {
          const prev = probeLineAtEdge(rect, rect.top + boundaryTop - Math.round(h * 0.9));
          const prevH = prev ? lineBoxHeight(prev.node, lineH) : 0;
          if (prev && boundaryTop - (prev.line.top - rect.top) > prevH * 1.25) {
            boundaryTop = (prev.line.top - rect.top) + prevH; // the repeated line's own bottom
          }
        }
      }
    } else {
      // Boundary fell in a gap/margin with no line straddling it — scan up to the
      // last text line and take its bottom.
      for (let y = overlapPx - 4; y >= Math.max(1, overlapPx - lineH * 1.8); y -= 4) {
        const above = probeLineAtEdge(rect, rect.top + y);
        if (above) {
          lastH = lineBoxHeight(above.node, lineH);
          boundaryTop = (above.line.top - rect.top) + lastH;
          break;
        }
      }
    }
    // The boundary must not sit more than ~half a line below where the overlap
    // actually ends — that would mark a mostly-fresh line as a repeat (the else
    // fallback can snap to a whole line when barely half a line repeats). Round it
    // back up to the nearer line; under a truly-repeated line that lands it above
    // the first line, and the check below drops it.
    if (boundaryTop != null && boundaryTop - overlapPx > lastH * 0.5) boundaryTop -= lastH;
    // Nothing repeated above the boundary (only a paragraph margin, or the page
    // starts fresh here) — nothing to mark, so hide.
    if (boundaryTop == null || !hasLineAbove(rect, boundaryTop)) { veil.style.display = 'none'; return; }
    veil.style.height = `${Math.max(0, Math.round(MD_PANE_PAD_TOP + boundaryTop - MD_SHADE_TOP))}px`;
    veil.style.display = 'block';
  }

  // The line height of the block a text node's line belongs to. An inline
  // element (a code span, a link) sits in its block's line box, so its own
  // line height says nothing about the line's.
  function lineBoxHeight(node, fallback) {
    let el = node && node.parentElement;
    while (el && el.parentElement && window.getComputedStyle(el).display === 'inline') el = el.parentElement;
    const h = el ? parseFloat(window.getComputedStyle(el).lineHeight) : NaN;
    return h > 0 ? h : fallback;
  }

  // Whether a whole text line sits between the page top and boundaryTop (both
  // relative to the viewport), i.e. the page repeats something. Probed rather
  // than compared with a line height, since lines differ in height.
  function hasLineAbove(rect, boundaryTop) {
    for (let y = boundaryTop - 2; y >= 1; y -= 3) {
      const probe = probeLineAtEdge(rect, rect.top + y);
      if (probe && probe.line.bottom - rect.top <= boundaryTop + 1) return true;
    }
    return false;
  }

  function handlePrimaryPaneScroll() {
    // A full-screen view scrolls under whatever is armed; nothing left a page.
    if (fullViewState()) { checkUnseenSoon(); return; }
    syncSecondaryPane();
    // An armed cell is a block's kind of target: it stays armed across a turn.
    if (state.activeSelection && !state.activeSelection.cell && !state.activeCard) {
      clearActiveTarget();
    }
  }

  // Re-measure the page window without rebuilding content. A height change (the
  // band 2/3↔full animation, or an image finishing decode) alters how much fits
  // below the left page's top line, never what sits at the top — so pin that top
  // line across the pass: refresh the spacers and the right-page seam, then
  // restore the scroll offset so mid-change snap nudges can't accumulate.
  function realignPagesPreservingTop() {
    fitPages(); // a width that wants the other number of pages
    const keepTop = state.primaryPane ? state.primaryPane.scrollTop : 0;
    updateBottomSpacer();
    syncSecondaryPane();
    // The column, just opened, is holding a block in place (holdColumnPlace).
    if (!(state.columnFocus && state.columnFocus.hold) && state.primaryPane && state.primaryPane.scrollTop !== keepTop) {
      state.primaryPane.scrollTop = keepTop;
    }
    // The composer bubble lives in ONE article copy (its counterpart is a blank
    // spacer), so unlike thread cards it cannot continue across the page split —
    // and layoutSpread is frozen while it's open. When this pass shrinks the
    // page window (band full→golden, window resize, an image settling), the
    // page bottom sweeps through the open bubble unless it re-fits here.
    fitActiveCommentCard();
    fitThreadReplyCard();
  }

  // Content-anchored counterpart to the pixel-preserving realign above. The
  // comment apparatus lives in the article flow and changes height with state
  // (composer bubble, one-line queued mark, waiting line, full thread card,
  // resolved count line). When such a change lands ABOVE the page top, a pixel
  // scrollTop slides different text under the reader and every later flip
  // inherits the error — so paging is shift-aware: capture which block sits at
  // the left page top, run the mutation, then move the scroll AND the page
  // grid by however far that block moved. Below-top changes move no captured
  // block and fall through untouched.
  function captureSpreadTopMarks(keepLine) {
    if (!state.primaryPane || !state.article) return null;
    const pane = state.primaryPane.getBoundingClientRect();
    const paneTop = pane.top;
    const articleTop = state.article.getBoundingClientRect().top;
    if (keepLine) {
      if (state.primaryPane.scrollTop === 0) return null;
      for (const offset of [1, 10, getRenderedLineHeight()]) {
        const probe = probeLineAtEdge(pane, paneTop + offset);
        if (probe && state.article.contains(probe.node)) {
          return [{ range: probe.range, top: probe.line.top - articleTop }];
        }
      }
    }
    let straddler = null;
    const marks = [];
    for (const el of state.article.querySelectorAll('[data-md-anchor-id]')) {
      const rect = el.getBoundingClientRect();
      if (!rect.height || rect.bottom <= paneTop + 1) continue;
      const mark = { id: el.getAttribute('data-md-anchor-id'), top: rect.top - articleTop };
      // The deepest block straddling the page top is the true anchor (a list
      // item beats its whole list: a mutation inside the list above the item
      // still shifts it). Blocks fully below are fallbacks in case a mutation
      // replaces the anchor element itself.
      if (rect.top <= paneTop + 1) { straddler = mark; continue; }
      marks.push(mark);
      if (marks.length >= 3) break;
    }
    if (straddler) marks.unshift(straddler);
    return marks.length ? marks : null;
  }

  function preserveSpreadTopAcross(mutate, { keepLine = false, realign } = {}) {
    const previousTop = state.primaryPane?.scrollTop || 0;
    const marks = captureSpreadTopMarks(keepLine);
    mutate();
    syncCellGaps(); // the rows are where their cells' notes put them before anything is measured
    let shifted = false;
    if (marks && state.primaryPane && state.article) {
      const articleTop = state.article.getBoundingClientRect().top;
      for (const mark of marks) {
        const rect = mark.range
          ? mark.range.getClientRects()[0]
          : getAnchorElement(mark)?.getBoundingClientRect();
        if (!rect?.height) continue;
        const shift = (rect.top - articleTop) - mark.top;
        if (Math.abs(shift) >= 0.5) {
          state.primaryPane.scrollTop = previousTop + shift;
          state.spreadGridTop = (state.spreadGridTop || 0) + shift;
          shifted = true;
        }
        break;
      }
    }
    if (realign) realign();
    else if (shifted) syncSecondaryPane();
  }

  // Hold the rendered box until both copies can adopt the decoded dimensions.
  // Even an uncached box must be reserved: otherwise Chromium reflows it before
  // the load listener can capture the reader's position.
  const articleImageSizes = new Map();
  const reservedArticleImages = new Set();
  let imageSettleRaf = 0;
  const articleImageKey = (img) => JSON.stringify([
    img.src.split('?')[0], img.dataset.mdSrc, img.getAttribute('width'), img.getAttribute('height'),
  ]);

  function rememberArticleImageSize(img, size) {
    if (img.naturalWidth && size.width > 0 && size.height > 0) {
      articleImageSizes.set(articleImageKey(img), { width: size.width, height: size.height });
    }
  }

  function scheduleArticleImageSettle() {
    if (imageSettleRaf || !reservedArticleImages.size) return;
    imageSettleRaf = requestAnimationFrame(() => {
      imageSettleRaf = 0;
      if (!band.isOpen() || fullscreenViewer.isOpen()) return;
      for (const img of reservedArticleImages) {
        if (!img.isConnected) reservedArticleImages.delete(img);
      }
      const reserved = [...reservedArticleImages];
      const loading = new Set(reserved.filter((img) => !img.complete).map((img) => img.src));
      const settled = reserved.filter((img) => !loading.has(img.src));
      if (!settled.length) return;
      preserveSpreadTopAcross(() => {
        for (const img of settled) {
          reservedArticleImages.delete(img);
          img.classList.remove('md-image-reserved');
          img.style.removeProperty('--md-image-width');
          img.style.removeProperty('--md-image-height');
        }
        for (const img of settled) rememberArticleImageSize(img, img.getBoundingClientRect());
      }, { keepLine: true, realign: realignPagesPreservingTop });
    });
  }

  function reserveArticleImages() {
    reservedArticleImages.clear();
    const images = [...state.article.querySelectorAll('img'), ...state.secondaryArticle.querySelectorAll('img')];
    const sizes = images.map((img) => {
      const cached = img.complete ? null : articleImageSizes.get(articleImageKey(img));
      return cached || img.getBoundingClientRect();
    });
    for (const [index, img] of images.entries()) {
      const size = sizes[index];
      if (img.complete) {
        rememberArticleImageSize(img, size);
      } else {
        reservedArticleImages.add(img);
        img.classList.add('md-image-reserved');
        img.style.setProperty('--md-image-width', `${size.width}px`);
        img.style.setProperty('--md-image-height', `${size.height}px`);
        img.addEventListener('load', scheduleArticleImageSettle, { once: true });
        img.addEventListener('error', scheduleArticleImageSettle, { once: true });
      }
    }
  }

  function isOpen() {
    // "Up" = open OR rolled-up (hidden) — both mean the viewer owns the band, so
    // mutual exclusion should still close it when the other viewer opens.
    return !!(state.shell && (band.isOpen() || band.isHidden()));
  }

  function hasBlockingMarkdownRefreshState() {
    // A pending edit batch freezes doc refreshes for the whole turn: the user
    // edits against the snapshot they started from, and reconciliation happens
    // once, at handoff (docs/dev/maintainer/md-editing-design.md, Conflicts).
    // An open composer or reply holds them too, since a render rebuilds the
    // article its card sits in. Queued comments alone do not: a render carries
    // their marks through (planRefreshThroughQueue).
    return fullscreenViewer.isOpen() || hasPendingMarkdownWork();
  }

  function hasPendingMarkdownWork() {
    return !!state.activeCard || !!state.threadReply || !!state.editing || state.blockOverlays.size > 0;
  }

  // What holds a thread-layer render. An armed block holds it as well: the
  // rebuild would drop its caret and hint. So does a document refresh held
  // back: the store and the document draw together, or a thread the agent
  // answered over its edit would drop the edit's seal from the old text.
  function renderHeld() {
    return hasBlockingMarkdownRefreshState() || !!state.activeTarget || !!state.pendingRefreshResult;
  }

  function stopMarkdownAutoRefresh() {
    if (state.refreshPollTimer) {
      clearInterval(state.refreshPollTimer);
      state.refreshPollTimer = null;
    }
    if (state.refreshDebounceTimer) {
      clearTimeout(state.refreshDebounceTimer);
      state.refreshDebounceTimer = null;
    }
    if (state.refreshPulseTimer) {
      clearTimeout(state.refreshPulseTimer);
      state.refreshPulseTimer = null;
    }
    if (state.shell) state.shell.classList.remove('vb-refreshed');
    state.pendingRefreshResult = null;
    state.pendingRefreshSignature = '';
    state.pendingRefreshStatSignature = '';
    state.pendingRefreshBeforeSend = false;
    state.refreshPulseStartedAt = 0;
    state.refreshPulseViewUpdated = true;
    state.refreshInFlight = false;
    dropRefreshHeld();
    markQueuedHolders([]);
  }

  function scheduleMarkdownRefreshPulseStop() {
    if (!state.refreshPulseStartedAt) return;
    if (state.refreshPulseTimer) clearTimeout(state.refreshPulseTimer);

    const elapsedMs = Date.now() - state.refreshPulseStartedAt;
    const remainingMs = Math.max(0, MARKDOWN_REFRESH_PULSE_MS - elapsedMs);
    if (state.refreshPulseViewUpdated && remainingMs === 0) {
      if (state.shell) state.shell.classList.remove('vb-refreshed');
      state.refreshPulseTimer = null;
      state.refreshPulseStartedAt = 0;
      return;
    }

    state.refreshPulseTimer = setTimeout(() => {
      state.refreshPulseTimer = null;
      scheduleMarkdownRefreshPulseStop();
    }, remainingMs || 100);
  }

  function startMarkdownRefreshPulse() {
    if (!state.shell) return;
    if (state.refreshPulseTimer) {
      clearTimeout(state.refreshPulseTimer);
      state.refreshPulseTimer = null;
    }
    state.refreshPulseStartedAt = Date.now();
    state.refreshPulseViewUpdated = false;
    state.shell.classList.remove('vb-refreshed');
    void state.shell.offsetWidth;
    state.shell.classList.add('vb-refreshed');
    scheduleMarkdownRefreshPulseStop();
  }

  function markMarkdownRefreshViewUpdated() {
    if (!state.refreshPulseStartedAt) return;
    state.refreshPulseViewUpdated = true;
    scheduleMarkdownRefreshPulseStop();
  }

  // Local image srcs render against the doc's own directory; the platform
  // file:// prefix comes from main with each read (see read-markdown-file).
  function markdownImageOptions(result) {
    const resolved = (result && result.path) || state.resolvedPath || state.filePath || '';
    const lastSlash = resolved.lastIndexOf('/');
    if (result && result.imageRoot) state.imageRoot = result.imageRoot;
    if (!state.imageRoot || lastSlash < 0) return null;
    return {
      rootUrl: state.imageRoot,
      docDir: resolved.slice(0, lastSlash) || '/',
      version: result && Number.isFinite(result.mtimeMs) ? result.mtimeMs : null,
      versionByPath: state.imageVersions,
    };
  }

  function applyMarkdownReadResult(result, { preserveScroll = false, rendered = null, seats = null, armed = null } = {}) {
    if (!result || !result.success || !state.article || !state.secondaryArticle) return false;
    const previousDoc = state.doc;
    const previousSourceText = state.sourceText;
    const nextSourceText = result.content || '';
    const nextDoc = rendered || renderMarkdownDocument(nextSourceText, markdownImageOptions(result));
    // A table shown full screen stays up across the refresh when the new
    // document still has it; the page comes back when it does not.
    if (state.tableFocus) {
      const nextId = preserveScroll
        ? anchorAfterRefresh(state.tableFocus.anchorId, previousDoc, nextDoc, previousSourceText, nextSourceText)
        : null;
      if (nextId) state.tableFocus.nextAnchorId = nextId;
      else exitTableFocus();
    }
    // The column stays up too, on the block the reader is at: where the
    // spread keeps its page by its offset, a column that kept its offset
    // would slide the text under the reader by whatever was written above.
    let columnPlace = null;
    if (state.columnFocus) {
      if (preserveScroll) columnPlace = columnPlaceAfter(previousDoc, nextDoc, previousSourceText, nextSourceText);
      else exitColumnFocus();
    }
    // A column rolled up with the band comes back on its block too, which
    // the refresh has renumbered like the rest.
    const resume = state.columnResume;
    if (resume && resume.id) {
      const id = preserveScroll && resume.token === state.openToken
        ? anchorAfterRefresh(resume.id, previousDoc, nextDoc, previousSourceText, nextSourceText) : null;
      state.columnResume = id ? { ...resume, id } : null;
    }
    const previousScrollTop = preserveScroll && state.primaryPane ? state.primaryPane.scrollTop : 0;
    const previousScrollLeft = state.tableFocus && state.primaryPane ? state.primaryPane.scrollLeft : 0;
    const changeRecords = preserveScroll
      ? computeMarkdownChangeRecords({
          oldDoc: previousDoc,
          newDoc: nextDoc,
          oldSource: previousSourceText,
          newSource: nextSourceText,
        })
      : [];
    state.resolvedPath = result.path || state.resolvedPath || state.filePath;
    state.doc = nextDoc;
    state.sourceText = nextSourceText;
    state.imageRefreshPending = false; // this full re-render carries the current image versions
    state.fileSignature = getMarkdownReadSignature(result);
    state.fileStatSignature = getMarkdownStatSignature(result);
    state.fileMtimeMs = Number.isFinite(result.mtimeMs) ? result.mtimeMs : null;
    setTitle(state.resolvedPath);
    clearActiveTarget();
    if (preserveScroll) recordMarkdownObservedChange(changeRecords);
    else clearMarkdownChangeHighlightState();
    if (!preserveScroll) {
      // Another document (or a cold re-read): its cards seat against a grid
      // from the top, not the previous document's remembered blanks.
      state.spreadGridTop = 0;
      state.keepSpacerByKey.clear();
    }
    // A live refresh carries queued comments through, onto their blocks' new
    // ids (planRefreshThroughQueue); a fresh open lays out as it is.
    if (preserveScroll) relayoutThroughQueuedComments(seats);
    else layoutSpread();
    if (preserveScroll && state.primaryPane) {
      const maxScrollTop = Math.max(0, state.primaryPane.scrollHeight - state.primaryPane.clientHeight);
      state.primaryPane.scrollTop = Math.min(previousScrollTop, maxScrollTop);
      if (state.tableFocus) state.primaryPane.scrollLeft = previousScrollLeft;
      else if (state.columnFocus) restoreColumnPlace(columnPlace);
      else state.spreadGridTop = state.primaryPane.scrollTop; // re-base the grid after a live refresh
      syncSecondaryPane();
    } else {
      state.spreadGridTop = 0; // a fresh open starts at the top
    }
    if (armed) rearmAfterRefresh(armed);
    return true;
  }

  // A clicked block waits for its first key: a letter comments, other keys
  // edit at the click. A refresh rebuilds the page, which dropped the armed
  // block, so that key went nowhere. When the agent left the block whole, it
  // re-arms there with its caret or selection; a rewritten block no longer
  // holds what the click pointed at. Only while the viewer has focus, so a
  // refresh never takes the keyboard from the terminal.
  function planArmedAcrossRefresh(opcodes, intact, byId) {
    const selection = state.activeSelection;
    const start = byId.get((selection && selection.anchorId) || getAnchorIdForTarget(state.activeTarget));
    const end = byId.get((selection && selection.endAnchorId) || (start && start.id));
    if (!start || !end || !intact.has(start.id) || !intact.has(end.id)
      || unchangedLineShift(opcodes, start.startLine, end.endLine) === null) return null;
    return {
      pane: state.activeTargetPane,
      start: intact.get(start.id),
      end: intact.get(end.id),
      selection,
      link: state.activeLink,
      imageIndex: imageIndexInBlock(state.activeTarget, state.activeImage),
    };
  }

  function armedInViewer() {
    return !!state.activeTarget && !!state.shell && state.shell.contains(document.activeElement);
  }

  function rearmAfterRefresh({ pane, start, end, selection, link, imageIndex }) {
    const article = pane === 'right' ? state.secondaryArticle : state.article;
    const target = article && getArticleAnchorById(article, start.id);
    if (!target) return;
    if (selection) {
      setActiveTarget(target, {
        selection: { ...selection, target, anchorId: start.id, endAnchorId: end.id, sourceStartLine: start.startLine },
      });
    } else {
      const image = imageIndex >= 0 ? target.querySelectorAll('img')[imageIndex] : null;
      armBlock(target, { link, image });
    }
  }

  // Queued comments ride a refresh. A mark seats back on its block's new id,
  // or, when the agent rewrote that block in place, on the block that took its
  // place, which the change pulse and bar mark as rewritten under the draft.
  // A selection comes along when its words are still in the block. The
  // refresh stays held (null) while a comment has nowhere to sit: its block
  // was deleted, split or merged, its selected words are gone, or a passage
  // across blocks changed; Send releases it.
  function planRefreshThroughQueue(result) {
    const armed = armedInViewer();
    if (!state.queuedComments.length && !armed) return { rendered: null, seats: null, armed: null, holders: [] };
    const nextSource = result.content || '';
    const rendered = renderMarkdownDocument(nextSource, markdownImageOptions(result));
    const oldAnchors = (state.doc && Array.isArray(state.doc.anchors)) ? state.doc.anchors : [];
    const opcodes = getLineDiffOpcodes(state.sourceText, nextSource);
    const intact = mapIntactAnchors(oldAnchors, rendered.anchors, opcodes);
    const byId = new Map(oldAnchors.map((anchor) => [anchor.id, anchor]));
    const plan = { opcodes, intact, byId, rendered, nextArticle: null };
    const seats = new Map();
    const holders = [];
    for (const comment of state.queuedComments) {
      const seat = seatQueuedComment(comment, plan);
      if (seat) seats.set(comment, seat);
      else holders.push(comment);
    }
    return { rendered, seats, armed: armed ? planArmedAcrossRefresh(opcodes, intact, byId) : null, holders };
  }

  // Where a queued comment sits in the new document; null when it has nowhere.
  function seatQueuedComment(comment, plan) {
    const { opcodes, intact, byId, rendered } = plan;
    const start = byId.get(comment.anchorId);
    const end = byId.get(comment.endAnchorId || comment.anchorId);
    if (!start || !end) return null;
    if (intact.has(start.id) && intact.has(end.id)
      && unchangedLineShift(opcodes, start.startLine, end.endLine) !== null) {
      return { start: intact.get(start.id), end: intact.get(end.id) };
    }
    if (start !== end) return null; // a passage across blocks the agent changed
    const block = findReplacementAnchor(start, rendered.anchors, opcodes);
    if (!block) return null;
    const seat = { start: block, end: block };
    if (isMarkdownSelectionKind(comment.targetKind) && comment.selectedText) {
      // Offsets index the block's text, which selectedText (the selection's
      // own string) need not match where a soft wrap is a newline. Matched
      // with whitespace collapsed: an agent that rewraps the paragraph moves
      // no words, and must not hold the write.
      const oldText = wsProfile(getAnchorTextFromArticle(state.article, start.id));
      const from = oldText.toCollapsed[comment.selectionStart];
      const words = oldText.text.slice(from, oldText.toCollapsed[comment.selectionEnd]).trim();
      if (!words) return null;
      // Parsed once per plan, only to find a selection in a rewritten block.
      plan.nextArticle = plan.nextArticle || createDetachedMarkdownArticle(rendered);
      const nextText = wsProfile(getAnchorTextFromArticle(plan.nextArticle, block.id));
      const at = nearestIndexOf(nextText.text, words, from);
      if (at < 0) return null;
      seat.selectionStart = nextText.toOrig[at];
      seat.selectionEnd = nextText.toOrig[at + words.length - 1] + 1;
    }
    return seat;
  }

  // A queued comment holding the agent's write says so on its mark, in the
  // words a held edit uses: the hue says something waits, the note says which
  // comment and that Send (or discarding the comment) lands it.
  function markQueuedHolders(holders) {
    for (const comment of state.queuedComments) {
      comment.holdsRefresh = holders.includes(comment);
      for (const mark of [comment.card, comment.cardCounterpart]) syncHeldRefreshNote(mark, comment.holdsRefresh);
    }
  }

  function syncHeldRefreshNote(mark, on) {
    if (!mark) return;
    const note = mark.querySelector('.md-sent-chip');
    if (on && !note) {
      const chip = document.createElement('span');
      chip.className = 'md-sent-chip';
      chip.textContent = HELD_REFRESH_NOTE;
      mark.append(chip);
    } else if (!on && note) {
      note.remove();
    }
  }

  function nearestIndexOf(text, words, near) {
    let best = -1;
    for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
      if (best < 0 || Math.abs(at - near) < Math.abs(best - near)) best = at;
    }
    return best;
  }

  function applyPendingMarkdownRefreshIfReady() {
    if (!state.pendingRefreshResult || !isOpen()) return false;
    const result = state.pendingRefreshResult;
    const plan = hasBlockingMarkdownRefreshState() ? null : planRefreshThroughQueue(result);
    if (!plan || plan.holders.length) {
      noteRefreshHeld();
      if (plan) markQueuedHolders(plan.holders);
      return false;
    }
    markQueuedHolders([]);
    const beforeSend = state.pendingRefreshBeforeSend;
    state.pendingRefreshResult = null;
    state.pendingRefreshSignature = '';
    state.pendingRefreshStatSignature = '';
    state.pendingRefreshBeforeSend = false;
    const applied = applyMarkdownReadResult(result, { preserveScroll: true, ...plan });
    if (applied) markMarkdownRefreshViewUpdated();
    // The doc changed on disk: the agent's new content. Its first change is
    // the one this refresh flashes highest in the document.
    if (applied) {
      const records = state.changeFlashRecords.slice();
      for (const record of records) {
        noteUnseen(`doc:${record.anchorId || record.sourceStartLine}`,
          (article) => changeRecordSpot(article, record) || article.firstElementChild);
      }
      if (!records.length) noteUnseen('doc:unlocated', (article) => article.firstElementChild);
      if (!beforeSend) {
        const first = records.sort((a, b) => (a.sourceStartLine || 0) - (b.sourceStartLine || 0))[0];
        agentWrote(first ? () => changeRecordSpot(state.article, first) : null);
      }
    }
    dropRefreshHeld(); // after the change's own keys, so the hue never blinks off
    return applied;
  }

  function schedulePendingMarkdownRefresh() {
    if (state.refreshDebounceTimer) clearTimeout(state.refreshDebounceTimer);
    state.refreshDebounceTimer = setTimeout(() => {
      state.refreshDebounceTimer = null;
      applyPendingMarkdownRefreshIfReady();
    }, MARKDOWN_REFRESH_DEBOUNCE_MS);
  }

  // Record the image mtimes a stat poll returned. A path seen for the first
  // time is seeded silently — its pixels were fetched at render, moments before
  // the seeding poll — and a missing file is seeded as null so its later
  // arrival counts as a change (healing an image rendered before the agent
  // generated it). True when a known image's mtime moved, i.e. the file was
  // rewritten after we fetched it.
  function updateImageVersions(imageMtimes) {
    if (!imageMtimes || typeof imageMtimes !== 'object') return [];
    const changed = [];
    for (const [path, mtime] of Object.entries(imageMtimes)) {
      const prev = state.imageVersions.get(path);
      if (!Number.isFinite(mtime)) {
        // A once-present image keeps its version: the cached pixels outlive
        // the deleted file, and a refetch would only blank them.
        if (prev === undefined) state.imageVersions.set(path, null);
        continue;
      }
      if (prev === mtime) continue;
      state.imageVersions.set(path, mtime);
      if (prev !== undefined) changed.push(path);
    }
    return changed;
  }

  // A regenerated image changes nothing in the md source, so the doc re-renders
  // from the text already in hand — only the ?v= cache-busters move — and
  // layoutSpread swaps the fresh HTML in with scroll, threads, and reserved
  // image heights all preserved by the existing machinery. layoutSpread refuses
  // while a card/edit owns the DOM, so the pending flag retries on later polls;
  // a full md refresh landing first clears it (applyMarkdownReadResult).
  function refreshEmbeddedImages() {
    state.doc = renderMarkdownDocument(state.sourceText, markdownImageOptions(null));
    state.imageRefreshPending = true;
  }

  function flushEmbeddedImageRefreshIfReady() {
    if (!state.imageRefreshPending || spreadLayoutFrozen()) return;
    state.imageRefreshPending = false;
    layoutSpread();
  }

  async function pollMarkdownFile(openToken) {
    if (!isOpen() || openToken !== state.openToken || state.refreshInFlight) return;
    if (!state.resolvedPath && !state.filePath) return;
    state.refreshInFlight = true;
    try {
      if (typeof statMarkdownFile !== 'function') {
        throw new Error('Markdown refresh stat API is unavailable');
      }
      const imagePaths = (state.doc && Array.isArray(state.doc.imagePaths)) ? state.doc.imagePaths : [];
      const statResult = await statMarkdownFile(state.resolvedPath || state.filePath, imagePaths);
      if (!isOpen() || openToken !== state.openToken) return;
      if (!statResult || !statResult.success) {
        throw new Error((statResult && statResult.error) || 'Markdown refresh stat failed');
      }
      const statSignature = getMarkdownStatSignature(statResult);
      if (!statSignature) {
        throw new Error('Markdown refresh stat response is missing mtime/size');
      }
      const changedImages = updateImageVersions(statResult.imageMtimes);
      if (changedImages.length) {
        refreshEmbeddedImages();
        for (const path of changedImages) noteUnseen(`image:${path}`, (article) =>
          Array.from(article.querySelectorAll('img')).find((img) => {
            try { return decodeURIComponent(new URL(img.src).pathname) === path; } catch { return false; }
          }));
        band.flash();
        agentWrote(null); // a regenerated image is the agent's new content too
      }
      flushEmbeddedImageRefreshIfReady();
      const currentStatSignature = state.pendingRefreshStatSignature || state.fileStatSignature;
      if (statSignature === currentStatSignature) {
        applyPendingMarkdownRefreshIfReady();
        return;
      }

      startMarkdownRefreshPulse();
      const result = await readMarkdownFile(state.resolvedPath || state.filePath);
      if (!isOpen() || openToken !== state.openToken) return;
      if (!result || !result.success) {
        throw new Error((result && result.error) || 'Markdown refresh read failed');
      }
      const signature = getMarkdownReadSignature(result);
      const resultStatSignature = getMarkdownStatSignature(result);
      const currentSignature = state.pendingRefreshSignature || state.fileSignature;
      if (!signature || signature === currentSignature) {
        state.fileStatSignature = statSignature;
        markMarkdownRefreshViewUpdated();
        applyPendingMarkdownRefreshIfReady();
        return;
      }
      state.pendingRefreshResult = result;
      state.pendingRefreshSignature = signature;
      state.pendingRefreshStatSignature = resultStatSignature || statSignature;
      state.pendingRefreshBeforeSend = false; // read after any Send: new content
      schedulePendingMarkdownRefresh();
    } catch (error) {
      stopMarkdownAutoRefresh();
      if (typeof showToast === 'function') {
        showToast(error && error.message ? error.message : 'Markdown refresh failed');
      }
    } finally {
      state.refreshInFlight = false;
    }
  }

  function startMarkdownAutoRefresh(openToken) {
    stopMarkdownAutoRefresh();
    // Immediate first poll: it seeds image versions right behind the render
    // that fetched them, so a regeneration in the gap before the first
    // interval tick still reads as a change.
    pollMarkdownFile(openToken);
    state.refreshPollTimer = setInterval(() => pollMarkdownSurface(openToken), MARKDOWN_REFRESH_POLL_MS);
  }

  // One tick reads the thread store, then the document, and draws the two
  // together. The agent writes a change before the anchor and reply that
  // follow it (contract.md), so a store read that sees those is followed by a
  // document read that sees the change: no tick shows a thread pointed at
  // text the page does not hold yet.
  async function pollMarkdownSurface(openToken) {
    if (state.surfacePollInFlight) return;
    state.surfacePollInFlight = true;
    try {
      const update = await readPolledThreadStore(openToken);
      await pollMarkdownFile(openToken);
      if (update && isOpen() && openToken === state.openToken) adoptPolledThreadStore(update);
    } finally {
      state.surfacePollInFlight = false;
    }
  }

  // The sidecar store changes on its own clock (the agent replies whenever).
  // A JSON signature gates re-renders; store read errors are non-fatal for the
  // reading surface. The read alone: pollMarkdownSurface adopts it once the
  // document has been read too.
  async function readPolledThreadStore(openToken) {
    if (!isOpen() || openToken !== state.openToken) return null;
    if (state.threadRenderPending && !renderHeld()) {
      state.threadRenderPending = false;
      relayoutThroughQueuedComments();
    }
    const doc = state.resolvedPath || state.filePath;
    if (!doc || typeof readMarkdownThreads !== 'function') return null;
    const gen = state.threadStoreGen;
    // Only a read no draft write crossed tells what the store holds now: one
    // begun before a write ended can lack the draft it wrote.
    const writes = draftWrites;
    const quiet = !draftWriting && !draftAsks.size;
    try {
      const result = await readMarkdownThreads({ docPath: doc });
      if (!isOpen() || openToken !== state.openToken) return null;
      if (!result || !result.success || !result.data) return null;
      if (quiet && writes === draftWrites) reconcileDrafts(result.data);
      const data = sentView(result.data);
      const sig = JSON.stringify(data);
      if (sig === state.threadStoreSig) return null;
      return { data, sig, gen };
    } catch {
      return null;
    }
  }

  function adoptPolledThreadStore({ data, sig, gen }) {
    if (gen !== state.threadStoreGen || sig === state.threadStoreSig) return;
    try {
      state.threadStoreGen += 1;
      state.threadStoreSig = sig;
      state.threadStore = data;
      syncChangeAgeToStoreTurn(data);
      noteSessionTurn(data);
      noteRepliesShown(data);
      // The agent's new words are new content; the first read after an open
      // only sets the baseline.
      const marks = agentMarks(data);
      const answered = state.agentMarks === null ? []
        : (data.threads || []).filter((t) => {
          const now = marks.get(t.id), before = state.agentMarks.get(t.id);
          return now && now !== (before || '[]');
        });
      state.agentMarks = marks;
      // A document change read in this tick lands with the store, in one
      // render: the agent's writes have moved on, so it is whole.
      if (state.refreshDebounceTimer) {
        clearTimeout(state.refreshDebounceTimer);
        state.refreshDebounceTimer = null;
      }
      if (!applyPendingMarkdownRefreshIfReady()) scheduleThreadLayerRender();
      syncWaiting();
      // A reply is the agent's last word on its thread (contract.md), so one
      // that answers it can end the round.
      const replied = answered.some(threadIsAnswered);
      for (const t of answered) {
        const messages = t.messages || [];
        const index = messages.findLastIndex((m) => m.author === 'agent');
        noteUnseen(`thread:${t.id}`, (article) => {
          const row = article.querySelector(`[data-md-keep-key="${escapeSelectorValue(`thread:${t.id}`)}"]`);
          if (!row) return null;
          if (index < 0) return row;
          return row.querySelector(`[data-md-message-index="${index}"]`);
        });
        agentWrote(() => resolveThreadTarget(state.article, t), { replied });
      }
      if (answered.length) band.flash();
    } catch {}
  }

  function scheduleThreadLayerRender() {
    // A held layout has to come back as pending, not be handed to layoutSpread
    // to swallow: the store signature is already recorded, so no later poll asks
    // for this render again and the agent's reply would never appear. Queued
    // comments do not hold it; their marks ride the render.
    if (renderHeld()) {
      state.threadRenderPending = true;
      return;
    }
    relayoutThroughQueuedComments();
  }

  // The thread layer draws what was sent; the drafts are the page's own
  // records (restoreDrafts).
  function adoptThreadStore(stored) {
    if (!stored) return;
    const data = sentView(stored);
    state.threadStoreGen += 1;
    state.threadStore = data;
    state.threadStoreSig = JSON.stringify(data);
    state.agentMarks = agentMarks(data);
    syncChangeAgeToStoreTurn(data);
    noteSessionTurn(data);
    noteRepliesShown(data);
  }

  // ——— What you had seen of the agent's replies when you began a message ———
  // A message you send carries the threads on its block whose reply you had
  // not seen when you began it (`unseen_replies`, agent-threads format.md),
  // so the agent does not read it as an answer to words it never showed
  // you. When each of the agent's messages was first shown is when the
  // viewer first held it: it shows a reply by its block as soon as it holds
  // it. Both times are this window's clock, never the agent's.
  const replyShown = createReplyShownClock();
  function noteRepliesShown(store) { replyShown.note(store); }

  // What a thread is on: its block, and in a table the cell it names (none
  // for one on the whole table). Null when it is not placed.
  function threadUnit(thread) {
    const target = resolveThreadTarget(state.article, thread);
    if (!target) return null;
    const cell = target.tagName === 'TABLE' ? cellIndexOf(target, threadCellIn(target, thread)) : null;
    return { anchorId: getAnchorIdForTarget(target), cell };
  }

  // One block, and in a table one cell unless either is the whole table's.
  function sameUnit(a, b) {
    return !!a && !!b && !!a.anchorId && a.anchorId === b.anchorId && (!a.cell || !b.cell || sameCell(a.cell, b.cell));
  }

  // The threads on `unit` whose reply you had not seen when you began a
  // message at `startedAt` (unseen-replies.js). A reply's own thread counts
  // wherever it is placed (`own`).
  function unseenRepliesOn(unit, startedAt, { own = null } = {}) {
    const store = state.threadStore;
    if ((!unit && !own) || !store) return [];
    return unseenReplies(store.threads, startedAt, replyShown, (t) => sameUnit(threadUnit(t), unit), own);
  }

  // A payload with its stamp, when there is one to carry.
  function withUnseen(payload, ids) {
    return ids && ids.length ? { ...payload, unseen: ids } : payload;
  }

  // A reply's: the threads on its thread's block, its own among them, whose
  // reply you had not seen when you began it.
  function replyUnseen(threadId) {
    const store = state.threadStore;
    const thread = store && Array.isArray(store.threads) ? store.threads.find((t) => t && t.id === threadId) : null;
    return thread ? unseenRepliesOn(threadUnit(thread), state.replyStartedAt.get(threadId), { own: threadId }) : [];
  }

  // The store's turn, and the time, when this window first read each
  // document: a later turn means you sent from here since, and an answer
  // written later came while you were here (answerIsFresh). Kept across
  // closing and reopening the document, as the review's is in main
  // (reviewSendState).
  const sessionBase = new Map();
  function noteSessionTurn(store) {
    const doc = state.resolvedPath || state.filePath;
    if (!doc || !store || sessionBase.has(doc)) return;
    sessionBase.set(doc, { turn: Number.isFinite(store.turn) ? store.turn : 0, at: Date.now() });
  }

  // { struck: true } counts struck text too: on-screen text, the editing
  // caret's coordinates, since struck text stays on screen and ⌫ reaches it.
  const ON_SCREEN = Object.freeze({ struck: true });
  function getSearchableTextNodes(root, { struck = false } = {}) {
    if (!root) return { text: '', nodes: [] };
    const filter = window.NodeFilter || {
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
    };
    const nodes = [];
    let text = '';
    const walker = document.createTreeWalker(root, filter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node || !node.nodeValue) return filter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return filter.FILTER_REJECT;
        const tagName = parent.tagName ? parent.tagName.toUpperCase() : '';
        if (tagName === 'SCRIPT' || tagName === 'STYLE') return filter.FILTER_REJECT;
        // Struck "deleted" decorations are not document text (searching,
        // anchoring, and offsets must see only the real content).
        if (!struck && parent.closest && parent.closest('del.md-pending-del, del.md-sent-del')) return filter.FILTER_REJECT;
        return filter.FILTER_ACCEPT;
      },
    });

    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue || '';
      nodes.push({
        node,
        start: text.length,
        end: text.length + value.length,
      });
      text += value;
    }
    return { text, nodes };
  }

  function unwrapElement(element) {
    if (!element || !element.parentNode) return;
    const parent = element.parentNode;
    while (element.firstChild) parent.insertBefore(element.firstChild, element);
    parent.removeChild(element);
    parent.normalize();
  }

  // Each mark's text goes back where it was, and a block is put together
  // again once, however many marks were in it.
  function clearSearchMarks() {
    if (!state.spreadLayout) return;
    const parents = new Set();
    for (const mark of Array.from(state.spreadLayout.querySelectorAll('mark.md-search-match'))) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parents.add(parent);
    }
    for (const parent of parents) parent.normalize();
  }

  // The match the search is at, said on the marks as they are drawn. A step
  // changes no text, and drawing every mark again to move one class was the
  // whole search over again.
  function markCurrentSearchMatch() {
    if (!state.spreadLayout) return;
    for (const mark of state.spreadLayout.querySelectorAll('mark.md-search-match.current')) mark.classList.remove('current');
    const at = state.search.currentIndex;
    if (!(at >= 0)) return;
    for (const mark of state.spreadLayout.querySelectorAll(`mark.md-search-match[data-md-search-index="${at}"]`)) mark.classList.add('current');
  }

  function getArticleAnchors(article) {
    if (!article) return [];
    return Array.from(article.querySelectorAll('[data-md-anchor-id]'));
  }

  function getArticleAnchorById(article, id) {
    if (!article || !id) return null;
    return article.querySelector(`[data-md-anchor-id="${escapeSelectorValue(id)}"]`);
  }

  // A table full screen shows its table alone, and so searches it alone: a
  // match in a block that is not on screen could not be gone to.
  function collectMarkdownSearchMatches(query) {
    const matches = [];
    const only = focusedTable();
    for (const anchor of getArticleAnchors(state.article)) {
      const anchorId = anchor.getAttribute('data-md-anchor-id');
      if (!anchorId) continue;
      if (only && anchor !== only && !only.contains(anchor)) continue;
      const { text } = getSearchableTextNodes(anchor);
      for (const range of findMarkdownSearchRanges(text, query)) {
        matches.push({
          index: matches.length,
          anchorId,
          start: range.start,
          end: range.end,
        });
      }
    }
    return matches;
  }

  // The piece's text node is split round the match and the match put in a
  // mark, by hand and with no Range. A Range was made for each piece until
  // 2026-12-07 (surroundContents), and a document adjusts every live Range
  // at each change made to it; one made here stays live until it is
  // collected, which is not before the loop is over. So n matches cost n
  // squared: the 7,607 an "o" finds in a document of 149 KB held the window
  // for 17 seconds on the pages and 38 in the column, which marks twice.
  function wrapTextPiece(piece, match) {
    if (!piece || !piece.node || piece.from >= piece.to) return;
    const mark = document.createElement('mark');
    mark.className = `md-search-match${match.index === state.search.currentIndex ? ' current' : ''}`;
    mark.setAttribute('data-md-search-index', String(match.index));
    try {
      const matched = piece.node.splitText(piece.from);
      matched.splitText(piece.to - piece.from);
      matched.parentNode.insertBefore(mark, matched);
      mark.appendChild(matched);
    } catch {
      // An offset the node no longer has: skip that visual piece without
      // dropping the match.
    }
  }

  // nodes: the anchor's text nodes, read once for all its matches
  // (applySearchMarksToArticle). The first one the match reaches is found
  // by halving, and the match is in it and the ones that follow.
  function renderSearchMatchInAnchor(nodes, match) {
    const pieces = [];
    let first = 0;
    for (let last = nodes.length; first < last;) {
      const middle = (first + last) >> 1;
      if (nodes[middle].end <= match.start) first = middle + 1;
      else last = middle;
    }
    for (let i = first; i < nodes.length && nodes[i].start < match.end; i++) {
      const segment = nodes[i];
      const start = Math.max(segment.start, match.start);
      const end = Math.min(segment.end, match.end);
      if (start >= end) continue;
      pieces.push({
        node: segment.node,
        from: start - segment.start,
        to: end - segment.start,
        absoluteStart: start,
      });
    }

    pieces
      .sort((a, b) => b.absoluteStart - a.absoluteStart || b.from - a.from)
      .forEach((piece) => wrapTextPiece(piece, match));
  }

  function applySearchMarksToArticle(article) {
    if (!article) return;
    const byAnchor = new Map();
    for (const match of state.search.matches) {
      if (!byAnchor.has(match.anchorId)) byAnchor.set(match.anchorId, []);
      byAnchor.get(match.anchorId).push(match);
    }

    for (const [anchorId, matches] of byAnchor.entries()) {
      const anchor = getArticleAnchorById(article, anchorId);
      if (!anchor) continue;
      // Read once. The matches are wrapped last first, and a wrap leaves the
      // head of the node it splits in that node (wrapTextPiece), so the
      // nodes and offsets read here hold for every match still to come.
      const { nodes } = getSearchableTextNodes(anchor);
      matches
        .slice()
        .sort((a, b) => b.start - a.start || b.end - a.end)
        .forEach((match) => renderSearchMatchInAnchor(nodes, match));
    }
  }

  function applyMarkdownSearchHighlights() {
    clearSearchMarks();
    applySearchMarksToArticle(state.article);
    applySearchMarksToArticle(state.secondaryArticle);
    updateChangeHighlights();
    updateSelectionHighlights();
  }

  function getElementTopInPrimaryArticle(element) {
    if (!element || !state.article) return 0;
    const elementRect = element.getBoundingClientRect();
    const articleRect = state.article.getBoundingClientRect();
    return elementRect.top - articleRect.top;
  }

  function getPrimarySearchMark(match) {
    if (!match || !state.article) return null;
    return state.article.querySelector(`mark.md-search-match[data-md-search-index="${match.index}"]`);
  }

  // rendered: the page was drawn again under an open search, not searched
  // or stepped. A full-screen view keeps its own place across that.
  function scrollMarkdownSearchMatchIntoView(match, { rendered = false } = {}) {
    if (!match || !state.primaryPane) return;
    const mark = getPrimarySearchMark(match);
    const anchor = getArticleAnchorById(state.article, match.anchorId);
    if (fullViewState()) {
      if (!rendered) showMatchInFullView(mark || anchor);
      return;
    }
    bringIntoSpread(mark || anchor);
  }

  // Full screen the view scrolls, so a match is scrolled to: left where it
  // is when it is in sight, and otherwise brought to the middle of what is
  // clear, which in a table is under its header row. Sideways, in a wide
  // table, by the least that shows it.
  function showMatchInFullView(target) {
    const pane = state.primaryPane;
    const vp = viewportRectOf(pane);
    const rect = target ? target.getBoundingClientRect() : null;
    if (!vp || !rect || !(rect.height > 0)) return;
    if (state.columnFocus) state.columnFocus.hold = null; // the search has the column now
    const table = focusedTable();
    const head = table && table.tHead ? table.tHead.getBoundingClientRect() : null;
    const inHead = !!head && rect.top >= head.top - 1 && rect.bottom <= head.bottom + 1;
    if (!inHead) {
      // The search bar lies over the top of the column on a narrow screen.
      const edge = state.columnFocus ? 56 : 6;
      const top = (head ? Math.max(vp.top, head.bottom) : vp.top) + edge;
      const bottom = vp.top + pane.clientHeight - edge;
      if (rect.top < top || rect.bottom > bottom) {
        pane.scrollTop += rect.top - top - Math.max(0, (bottom - top - rect.height) / 2);
      }
    }
    if (state.tableFocus) revealInFullView(target.getBoundingClientRect());
  }

  // Where a search starts, full screen: the first match on the screen or
  // under it, as a browser's does, and the first of all when every match is
  // above. The pages start from the block nearest their middle
  // (getBestInitialMarkdownSearchIndex); a table is one block, and a column
  // can be read finer than by its blocks.
  function searchIndexFromScreen() {
    const vp = viewportRectOf(state.primaryPane);
    if (!vp || !state.article) return -1;
    let first = -1;
    for (const mark of state.article.querySelectorAll('mark.md-search-match')) {
      const rect = mark.getBoundingClientRect();
      if (!(rect.height > 0)) continue;
      const index = Number(mark.getAttribute('data-md-search-index'));
      if (first < 0) first = index;
      if (rect.bottom > vp.top) return index;
    }
    return first;
  }

  // Show `target`, an element of the primary article, on one of the spread's
  // two pages: left alone when a page that is shown already holds it, otherwise
  // the spread jumps so it sits a third of the way down the left page. A narrow
  // window shows the left page alone.
  function bringIntoSpread(target) {
    if (!target || !state.primaryPane || fullViewState()) return;
    const targetTop = getElementTopInPrimaryArticle(target);
    const paneTop = state.primaryPane.scrollTop;
    const paneHeight = state.primaryPane.clientHeight || 0;
    if (!paneHeight) return;

    const margin = 24;
    const leftStart = paneTop;
    const leftEnd = paneTop + paneHeight;
    const pageAdvance = getSpreadPageAdvance();
    const rightStart = paneTop + pageAdvance;
    const rightEnd = rightStart + paneHeight;
    const isInLeft = targetTop >= leftStart + margin && targetTop <= leftEnd - margin;
    const isInRight = !onePage() && targetTop >= rightStart + margin
      && targetTop <= rightEnd - margin;

    if (!isInLeft && !isInRight) {
      state.primaryPane.scrollTop = Math.max(0, targetTop - paneHeight * 0.35);
      state.spreadGridTop = state.primaryPane.scrollTop; // jump re-bases the grid
    }
    syncSecondaryPane();
  }

  function getBestInitialMarkdownSearchIndex(matches) {
    if (!matches.length || !state.primaryPane) return -1;
    const center = state.primaryPane.scrollTop + (state.primaryPane.clientHeight || 0) / 2;
    let bestIndex = 0;
    let bestDistance = Infinity;
    // A block is measured once, however many matches are in it.
    const tops = new Map();
    const topOf = (anchorId) => {
      if (!tops.has(anchorId)) {
        const anchor = getArticleAnchorById(state.article, anchorId);
        tops.set(anchorId, anchor ? contentOffsetTop(anchor) : 0);
      }
      return tops.get(anchorId);
    };

    for (let i = 0; i < matches.length; i++) {
      const top = topOf(matches[i].anchorId);
      const distance = Math.abs(top - center);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  function getMarkdownSearchResult() {
    return {
      matchCount: state.search.matches.length,
      currentIndex: state.search.currentIndex,
      query: state.search.query,
    };
  }

  function openSearch() {
    if (!isOpen()) return getMarkdownSearchResult();
    state.search.isOpen = true;
    return getMarkdownSearchResult();
  }

  function closeSearch() {
    state.search.isOpen = false;
    state.search.query = '';
    state.search.matches = [];
    state.search.currentIndex = -1;
    clearSearchMarks();
    updateChangeHighlights();
    updateSelectionHighlights();
    // Hand focus back to the doc only when it's actually on screen — closing a
    // search as the band rolls up must not focus the hidden shell.
    if (band.isOpen()) {
      focusViewer();
    }
    syncSecondaryPane();
    return getMarkdownSearchResult();
  }

  function runSearch(query) {
    if (!isOpen()) return closeSearch();
    state.search.isOpen = true;
    state.search.query = String(query || '');
    state.search.matches = [];
    state.search.currentIndex = -1;
    clearSearchMarks();

    if (!state.search.query) {
      updateChangeHighlights();
      syncSecondaryPane();
      return getMarkdownSearchResult();
    }

    state.search.matches = collectMarkdownSearchMatches(state.search.query);
    state.search.currentIndex = getBestInitialMarkdownSearchIndex(state.search.matches);
    applyMarkdownSearchHighlights();
    if (fullViewState() && state.search.matches.length) {
      // Measured on the marks, which are drawn by now.
      const from = searchIndexFromScreen();
      if (from >= 0 && from !== state.search.currentIndex) {
        state.search.currentIndex = from;
        markCurrentSearchMatch();
      }
    }
    if (state.search.currentIndex >= 0) {
      scrollMarkdownSearchMatchIntoView(state.search.matches[state.search.currentIndex]);
    } else {
      syncSecondaryPane();
    }
    return getMarkdownSearchResult();
  }

  function navigateSearch(delta) {
    if (!state.search.isOpen || state.search.matches.length === 0) return getMarkdownSearchResult();
    const count = state.search.matches.length;
    state.search.currentIndex = (state.search.currentIndex + delta + count) % count;
    markCurrentSearchMatch();
    scrollMarkdownSearchMatchIntoView(state.search.matches[state.search.currentIndex]);
    return getMarkdownSearchResult();
  }

  function refreshSearchAfterRender() {
    if (!state.search.isOpen || !state.search.query) return false;
    const previousIndex = state.search.currentIndex;
    state.search.matches = collectMarkdownSearchMatches(state.search.query);
    state.search.currentIndex = Math.min(previousIndex, state.search.matches.length - 1);
    if (state.search.currentIndex < 0 && state.search.matches.length > 0) {
      state.search.currentIndex = 0;
    }
    applyMarkdownSearchHighlights();
    if (state.search.currentIndex >= 0) {
      scrollMarkdownSearchMatchIntoView(state.search.matches[state.search.currentIndex], { rendered: true });
    } else {
      syncSecondaryPane();
    }
    return true;
  }

  // A search does not cross between the pages and a full-screen view: its
  // matches are the view's (a table full screen searches its table), and
  // its bar is drawn where the view is. It is closed on the way.
  // The view is changing: an open search closes, the document's and the
  // terminal's alike, whose bar is where the view it was opened in put it.
  function closeSearchForViewChange() {
    const current = typeof getSearchState === 'function' ? getSearchState() : null;
    if (current && current.isOpen && current.scope === 'terminal' && typeof closeSearchBar === 'function') {
      closeSearchBar({ restoreFocus: false });
      return;
    }
    if (!state.search.isOpen) return;
    if (typeof closeSearchBar === 'function') closeSearchBar();
    else closeSearch();
  }

  function getSearchSelectionText() {
    if (!isOpen()) return '';
    const selection = window.getSelection && window.getSelection();
    if (!selection || selection.isCollapsed) return '';
    const anchorNode = selection.anchorNode;
    const focusNode = selection.focusNode;
    if (
      !state.shell.contains(anchorNode && anchorNode.nodeType === 1 ? anchorNode : anchorNode && anchorNode.parentNode)
      || !state.shell.contains(focusNode && focusNode.nodeType === 1 ? focusNode : focusNode && focusNode.parentNode)
    ) {
      return '';
    }
    return String(selection.toString() || '').trim();
  }

  function getElementForNode(node) {
    if (!node) return null;
    return node.nodeType === 1 ? node : node.parentElement;
  }

  function getAnchorForNode(node) {
    const element = getElementForNode(node);
    return element && element.closest ? element.closest('[data-md-anchor-id]') : null;
  }

  function isNodeInsideMarkdown(node) {
    const element = getElementForNode(node);
    return !!(element && state.spreadLayout && state.spreadLayout.contains(element));
  }

  function getRangeEndRect(range) {
    if (!range) return null;
    const rects = Array.from(range.getClientRects ? range.getClientRects() : [])
      .filter((rect) => rect && (rect.width > 0 || rect.height > 0));
    return rects[rects.length - 1] || (range.getBoundingClientRect ? range.getBoundingClientRect() : null);
  }

  // DOM position → offset in the SAME filtered text space getTextPositionWithin
  // and createTextRangeWithin map back from (getSearchableTextNodes: struck del
  // decorations are excluded). Counting raw DOM text here instead shifted every
  // caret and selection highlight left on a block already carrying marks. A
  // position inside excluded text lands at the boundary before it.
  function getTextOffsetWithin(root, container, offset, textOptions) {
    if (!root || !container) return 0;
    try {
      const point = document.createRange();
      point.setStart(container, offset);
      point.collapse(true);
      let count = 0;
      for (const segment of getSearchableTextNodes(root, textOptions).nodes) {
        const value = String(segment.node.nodeValue || '');
        if (segment.node === container) return count + Math.max(0, Math.min(offset, value.length));
        if (point.comparePoint(segment.node, value.length) > 0) break;
        count += value.length;
      }
      return count;
    } catch {
      return 0;
    }
  }

  function getTextPositionWithin(root, offset, textOptions) {
    if (!root || !Number.isFinite(offset)) return null;
    const { nodes } = getSearchableTextNodes(root, textOptions);
    const targetOffset = Math.max(0, offset);
    const segment = nodes.find((part) => targetOffset < part.end);
    const last = nodes[nodes.length - 1];
    if (!segment && !last) return null;
    const at = segment
      ? { node: segment.node, offset: Math.max(0, targetOffset - segment.start) }
      : { node: last.node, offset: String(last.node.nodeValue || '').length };
    // An offset at a table cell's end falls in the text between the cells,
    // where a caret or a mark has no place: it rests in the cell instead.
    return cellPositionFor(at.node) || at;
  }

  function createTextRangeWithin(root, start, end, textOptions) {
    if (!root || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const startPosition = getTextPositionWithin(root, start, textOptions);
    const endPosition = getTextPositionWithin(root, end, textOptions);
    if (!startPosition || !endPosition) return null;
    try {
      const range = document.createRange();
      range.setStart(startPosition.node, startPosition.offset);
      range.setEnd(endPosition.node, endPosition.offset);
      return range;
    } catch {
      return null;
    }
  }

  const CHANGE_HOVER_HIGHLIGHT_NAMES = ['md-change-hover-exact', 'md-change-hover-anchor'];
  function clearChangeHoverHighlight() {
    const highlights = window.CSS && window.CSS.highlights;
    if (!highlights || typeof highlights.delete !== 'function') return;
    for (const name of CHANGE_HOVER_HIGHLIGHT_NAMES) highlights.delete(name);
  }

  // Hover a barred block (in a table, a barred cell) → its changed ranges
  // light up while the pointer rests there; leaving clears them. Delegated
  // from the spread layout; the element guard keeps descendant mouseovers cheap.
  function handleChangeBarHover(event) {
    const target = event.target && event.target.closest
      ? event.target.closest('.md-change-bar')
      : null;
    if (target === state.changeHoverEl) return;
    state.changeHoverEl = target;
    clearChangeHoverHighlight();
    if (!target) return;
    const highlights = window.CSS && window.CSS.highlights;
    if (!highlights || typeof highlights.set !== 'function' || typeof window.Highlight !== 'function') return;
    const article = target.closest('.md-viewer-body');
    const marks = (state.changeBarRecords && state.changeBarRecords.get(target)) || [];
    const byKind = { exact: [], anchor: [] };
    for (const { record, entry } of marks) {
      if (entry) { // a table's cell: the words that changed in it
        if (cellText(target) !== entry.text) continue;
        for (const kind of ['exact', 'anchor']) {
          for (const span of entry[kind]) {
            const range = createTextRangeWithin(target, span.start, span.end);
            if (range) byKind[kind].push(range);
          }
        }
        continue;
      }
      const kind = record.kind === 'anchor' ? 'anchor' : 'exact';
      byKind[kind].push(...createChangeHighlightRangesForArticle(article, record));
    }
    try {
      if (byKind.exact.length) highlights.set('md-change-hover-exact', new window.Highlight(...byKind.exact));
      if (byKind.anchor.length) highlights.set('md-change-hover-anchor', new window.Highlight(...byKind.anchor));
    } catch {}
  }

  function clearChangeFlashTimer() {
    if (state.changeFlashTimer) {
      clearTimeout(state.changeFlashTimer);
      state.changeFlashTimer = 0;
    }
  }

  function clearChangePulse() {
    for (const { el, cls } of state.changePulseEls) {
      el.classList.remove(cls);
      el.style.animationDelay = '';
    }
    state.changePulseEls = [];
  }

  // Pulse the changed block(s) themselves — the freshly rendered anchor elements,
  // or in a table the cells that changed and the seam a row left — so the tint
  // rides the text (no overlay to re-measure on scroll). Called from
  // layoutSpread after the render, since startChangeFlash runs while the DOM still
  // holds the old content.
  function applyChangePulse() {
    clearChangePulse();
    const records = state.changeFlashRecords;
    if (!records || !records.length || !state.article || !state.secondaryArticle) return;
    const targets = [];
    const seen = new Map();
    for (const record of records) {
      for (const article of [state.article, state.secondaryArticle]) {
        for (const mark of changeMarksIn(article, record)) {
          const cls = mark.cls === 'md-change-bar' ? 'md-change-pulse' : `${mark.cls}-pulse`;
          if (!seen.has(mark.el)) seen.set(mark.el, new Set());
          if (seen.get(mark.el).has(cls)) continue;
          seen.get(mark.el).add(cls);
          targets.push({ el: mark.el, cls });
        }
      }
    }
    if (!targets.length) return;
    // Force a reflow so re-adding the class restarts the animation when the same
    // block pulses again without a full re-render (mirrors the review viewer's pulseEl).
    void state.article.offsetWidth;
    // A rebuild hands the pulse fresh elements, where it would start over: a
    // Send moments after a change landed flashed it again, as if the Send had
    // made it. The pulse resumes at its elapsed time instead.
    const elapsed = Math.max(0, Date.now() - state.changeFlashStartedAt);
    for (const target of targets) {
      target.el.style.animationDelay = `-${elapsed}ms`;
      target.el.classList.add(target.cls);
      state.changePulseEls.push(target);
    }
  }

  function stopChangeFlash() {
    clearChangeFlashTimer();
    state.changeFlashToken += 1;
    state.changeFlashRecords = [];
    clearChangePulse();
  }

  function clearMarkdownChangeHighlightState() {
    state.changeHighlightBatches = [];
    state.changeClockTurn = null;
    state.changeBarRecords = null;
    state.changeHoverEl = null;
    stopChangeFlash();
    clearChangeHoverHighlight();
  }

  function startChangeFlash(records) {
    clearChangeFlashTimer();
    const flashRecords = (Array.isArray(records) ? records : [])
      .filter((record) => record && (record.kind === 'exact' || record.kind === 'anchor'));
    state.changeFlashToken += 1;
    const token = state.changeFlashToken;
    state.changeFlashRecords = flashRecords;
    state.changeFlashStartedAt = Date.now();
    clearChangePulse();
    if (!flashRecords.length) {
      return;
    }

    // The pulse classes land in the following layoutSpread (fresh DOM); here we
    // just arm the lifecycle and the removal timer.
    state.changeFlashTimer = setTimeout(() => {
      if (state.changeFlashToken !== token) return;
      state.changeFlashRecords = [];
      state.changeFlashTimer = 0;
      clearChangePulse();
    }, MARKDOWN_CHANGE_FLASH_MS);
  }

  function mergeTextRanges(ranges) {
    const sorted = (Array.isArray(ranges) ? ranges : [])
      .filter((range) => range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const range of sorted) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) {
        last.end = Math.max(last.end, range.end);
      } else {
        merged.push({ start: range.start, end: range.end });
      }
    }
    return merged;
  }

  function createDetachedMarkdownArticle(doc) {
    const article = document.createElement('article');
    article.className = 'md-viewer-body';
    article.innerHTML = doc && doc.html ? doc.html : '';
    return article;
  }

  function lineRangesIntersect(aStart, aEnd, bStart, bEnd) {
    if (!Number.isFinite(aStart) || !Number.isFinite(aEnd) || !Number.isFinite(bStart) || !Number.isFinite(bEnd)) return false;
    return aStart <= bEnd && bStart <= aEnd;
  }

  function lineRangeOverlap(aStart, aEnd, bStart, bEnd) {
    if (!lineRangesIntersect(aStart, aEnd, bStart, bEnd)) return 0;
    return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart) + 1);
  }

  function getAnchorsIntersectingLineRange(anchors, startLine, endLine) {
    if (!Array.isArray(anchors) || !Number.isFinite(startLine) || !Number.isFinite(endLine) || endLine < startLine) return [];
    return anchors.filter((anchor) => anchor && lineRangesIntersect(anchor.startLine, anchor.endLine, startLine, endLine));
  }

  function getBestOldAnchorForNewAnchor(newAnchor, oldAnchors, oldStartLine, oldEndLine) {
    if (!newAnchor || !Array.isArray(oldAnchors) || oldEndLine < oldStartLine) return null;
    const candidates = getAnchorsIntersectingLineRange(oldAnchors, oldStartLine, oldEndLine);
    if (candidates.length === 0) return findAnchorForLine(oldAnchors, oldStartLine);
    return candidates
      .slice()
      .sort((a, b) => {
        const typeDelta = (a.type === newAnchor.type ? 0 : 1) - (b.type === newAnchor.type ? 0 : 1);
        if (typeDelta) return typeDelta;
        const overlapDelta = lineRangeOverlap(b.startLine, b.endLine, oldStartLine, oldEndLine)
          - lineRangeOverlap(a.startLine, a.endLine, oldStartLine, oldEndLine);
        if (overlapDelta) return overlapDelta;
        return Math.abs(a.startLine - oldStartLine) - Math.abs(b.startLine - oldStartLine);
      })[0] || null;
  }

  function getAnchorTextFromArticle(article, anchorId) {
    const element = getArticleAnchorById(article, anchorId);
    return element ? getSearchableTextNodes(element).text : '';
  }

  function addExactChangeRecord(exactByAnchor, anchor, ranges, anchorText) {
    const anchorId = anchor && anchor.id;
    if (!anchorId) return;
    const merged = mergeTextRanges(ranges);
    if (!merged.length) return;
    const existing = exactByAnchor.get(anchorId) || {
      kind: 'exact',
      anchorId,
      sourceStartLine: anchor.startLine,
      sourceEndLine: anchor.endLine,
      anchorText,
      ranges: [],
    };
    existing.ranges = mergeTextRanges(existing.ranges.concat(merged));
    existing.snippets = existing.ranges
      .map((range) => String(anchorText || '').slice(range.start, range.end))
      .filter(Boolean);
    exactByAnchor.set(anchorId, existing);
  }

  function addAnchorChangeRecord(anchorRecords, anchor, anchorText = '', ranges = []) {
    if (!anchor || !anchor.id) return;
    const merged = mergeTextRanges(ranges);
    const existing = anchorRecords.get(anchor.id) || {
      kind: 'anchor',
      anchorId: anchor.id,
      sourceStartLine: anchor.startLine,
      sourceEndLine: anchor.endLine,
      anchorText,
      ranges: [],
    };
    existing.anchorText = anchorText || existing.anchorText;
    existing.ranges = mergeTextRanges(existing.ranges.concat(merged));
    existing.snippets = existing.ranges
      .map((range) => String(existing.anchorText || '').slice(range.start, range.end))
      .filter(Boolean);
    anchorRecords.set(anchor.id, existing);
  }

  // A pure deletion collapses to a seam in the new doc; mark the surviving
  // block on EACH side so the void is bracketed — one-sided marking can't say
  // whether the removed content sat above or below the bar. This mirrors the
  // word-level treatment (findDeletionAnchorRanges marks a surviving word on
  // each side of an intra-block cut). A block straddling the seam IS both
  // sides: a deletion inside one surviving block marks just that block.
  function findAnchorsFlankingDeletion(anchors, seamLine) {
    const results = [];
    const after = findAnchorForLine(anchors, seamLine);
    if (after) results.push(after);
    if (after && after.startLine < seamLine) return results;
    let before = null;
    for (const anchor of anchors) {
      if (!anchor || anchor.endLine >= seamLine) continue;
      if (
        !before
        || anchor.endLine > before.endLine
        || (anchor.endLine === before.endLine && anchor.startLine > before.startLine)
      ) {
        before = anchor;
      }
    }
    if (before && (!after || before.id !== after.id)) results.push(before);
    return results;
  }

  // A table's change is its cells'. What a cell shows is its content and how
  // its column is aligned; what it reads as is its text, which is how a mark
  // finds its cell again in a table that has changed since.
  const isTableElement = (element) => !!element && element.tagName === 'TABLE';
  const cellText = (cell) => getSearchableTextNodes(cell).text;
  const rowTextOf = (row) => Array.from(row.children).map(cellText).join('\u0001');
  const tableRowKeys = (table) => Array.from(table.querySelectorAll('tr')).map((row) => (
    Array.from(row.children).map((cell) => `${cell.getAttribute('style') || ''}\u0002${cell.innerHTML}`)));

  // A table's record: found again as a block's is (its id, text and lines),
  // and marking `table.cells` and `table.cuts` in place of the block.
  function tableChangeRecord(tableRecords, anchor, element) {
    if (!tableRecords.has(anchor.id)) {
      tableRecords.set(anchor.id, {
        kind: 'exact',
        anchorId: anchor.id,
        sourceStartLine: anchor.startLine,
        sourceEndLine: anchor.endLine,
        anchorText: getSearchableTextNodes(element).text,
        ranges: [],
        snippets: [],
        table: { cells: [], cuts: [] },
      });
    }
    return tableRecords.get(anchor.id);
  }

  // A seam where rows went: before row `row` of the table (its row count:
  // under the last row), remembered by the rows on either side of it.
  function addTableCut(record, element, row) {
    if (record.table.cuts.some((cut) => cut.row === row)) return;
    const rows = element.querySelectorAll('tr');
    record.table.cuts.push({
      row,
      above: row > 0 && rows[row - 1] ? rowTextOf(rows[row - 1]) : null,
      below: rows[row] ? rowTextOf(rows[row]) : null,
    });
  }

  // The old table told from the new one, cell by cell: each changed cell
  // with the words that changed in it (what hovering it lights), the cell
  // that closed up where one was taken out of its row, and a seam for each
  // run of rows that went.
  function addTableChanges(record, oldElement, newElement) {
    const { cells, cuts } = diffTableCells(tableRowKeys(oldElement), tableRowKeys(newElement));
    const oldRows = oldElement.querySelectorAll('tr');
    const newRows = newElement.querySelectorAll('tr');
    for (const { row, col, was, closed } of cells) {
      const text = cellText(newRows[row].children[col]);
      const before = was ? cellText(oldRows[was.row].children[was.col]) : (closed ? null : '');
      record.table.cells.push({
        row,
        col,
        text,
        rowText: rowTextOf(newRows[row]),
        closed: !!closed, // nothing in it changed: a cell beside it went
        exact: before == null ? [] : findInsertedTextRanges(before, text),
        anchor: before ? findDeletionAnchorRanges(before, text) : [],
      });
    }
    for (const row of cuts) addTableCut(record, newElement, row);
  }

  function computeMarkdownChangeRecords({ oldDoc, newDoc, oldSource, newSource }) {
    if (!oldDoc || !newDoc || oldSource === newSource) return [];
    const oldAnchors = Array.isArray(oldDoc.anchors) ? oldDoc.anchors : [];
    const newAnchors = Array.isArray(newDoc.anchors) ? newDoc.anchors : [];
    if (!newAnchors.length) return [];

    const oldArticle = createDetachedMarkdownArticle(oldDoc);
    const newArticle = createDetachedMarkdownArticle(newDoc);
    const exactByAnchor = new Map();
    const anchorRecords = new Map();
    const tableRecords = new Map();
    const tablesTold = new Set();
    const opcodes = getLineDiffOpcodes(oldSource, newSource);

    // The old table a new one continues: the one a line the edit left alone
    // is a line of in both.
    const oldTableOf = (newAnchor) => {
      for (const op of opcodes) {
        if (!op || op.tag !== 'equal') continue;
        const from = Math.max(newAnchor.startLine, op.j1 + 1);
        if (from > Math.min(newAnchor.endLine, op.j2)) continue;
        const line = from - (op.j1 - op.i1);
        const old = oldAnchors.find((anchor) => anchor && anchor.type === newAnchor.type
          && anchor.startLine <= line && anchor.endLine >= line);
        if (old) return old;
      }
      return null;
    };
    // Tell a table's change cell by cell, once however many of its lines
    // changed. False when there is no old table to tell it from: the table
    // is new, and is marked as a new block is.
    const tellTable = (newAnchor, newElement, oldAnchor) => {
      if (tablesTold.has(newAnchor.id)) return true;
      const oldElement = oldAnchor ? getArticleAnchorById(oldArticle, oldAnchor.id) : null;
      if (!isTableElement(oldElement)) return false;
      tablesTold.add(newAnchor.id);
      addTableChanges(tableChangeRecord(tableRecords, newAnchor, newElement), oldElement, newElement);
      return true;
    };
    // A table beside lines that went: a seam along the edge they lay past.
    const cutTableEdge = (anchor, element, top) => addTableCut(
      tableChangeRecord(tableRecords, anchor, element), element, top ? 0 : element.querySelectorAll('tr').length);

    for (const op of opcodes) {
      if (!op || op.tag === 'equal') continue;
      const oldStartLine = op.i1 + 1;
      const oldEndLine = op.i2;
      const newStartLine = op.j1 + 1;
      const newEndLine = op.j2;

      if (op.tag === 'delete' || op.j1 === op.j2) {
        const flanks = findAnchorsFlankingDeletion(newAnchors, newStartLine)
          .map((anchor) => ({ anchor, element: getArticleAnchorById(newArticle, anchor.id) }));
        // Rows taken out of a table are that table's change, and not the
        // next block's as well.
        const own = flanks.find(({ anchor, element }) => {
          if (!isTableElement(element)) return false;
          const inside = anchor.startLine < newStartLine && anchor.endLine >= newStartLine;
          const old = oldTableOf(anchor)
            || (inside ? getBestOldAnchorForNewAnchor(anchor, oldAnchors, oldStartLine, oldEndLine) : null);
          return !!old && lineRangesIntersect(old.startLine, old.endLine, oldStartLine, oldEndLine)
            && tellTable(anchor, element, old);
        });
        if (own) continue;
        for (const { anchor, element } of flanks) {
          const inside = anchor.startLine < newStartLine && anchor.endLine >= newStartLine;
          if (isTableElement(element) && !inside) cutTableEdge(anchor, element, anchor.startLine >= newStartLine);
          else addAnchorChangeRecord(anchorRecords, anchor, getAnchorTextFromArticle(newArticle, anchor.id));
        }
        continue;
      }

      const changedAnchors = getAnchorsIntersectingLineRange(newAnchors, newStartLine, newEndLine);
      if (!changedAnchors.length) {
        const anchor = findAnchorForLine(newAnchors, newStartLine);
        const element = anchor ? getArticleAnchorById(newArticle, anchor.id) : null;
        if (isTableElement(element)) cutTableEdge(anchor, element, anchor.startLine > newEndLine);
        else addAnchorChangeRecord(anchorRecords, anchor, anchor ? getAnchorTextFromArticle(newArticle, anchor.id) : '');
        continue;
      }

      for (const newAnchor of changedAnchors) {
        const newElement = getArticleAnchorById(newArticle, newAnchor.id);
        if (!newElement) continue;
        const oldAnchor = getBestOldAnchorForNewAnchor(newAnchor, oldAnchors, oldStartLine, oldEndLine);
        if (isTableElement(newElement) && tellTable(newAnchor, newElement, oldTableOf(newAnchor) || oldAnchor)) continue;
        const oldElement = oldAnchor ? getArticleAnchorById(oldArticle, oldAnchor.id) : null;
        const newText = getSearchableTextNodes(newElement).text;
        const oldText = oldElement ? getSearchableTextNodes(oldElement).text : '';
        const ranges = findInsertedTextRanges(oldText, newText);
        const deletionAnchorRanges = findDeletionAnchorRanges(oldText, newText);
        if (ranges.length > 0) {
          addExactChangeRecord(exactByAnchor, newAnchor, ranges, newText);
        }
        if (deletionAnchorRanges.length > 0) {
          addAnchorChangeRecord(anchorRecords, newAnchor, newText, deletionAnchorRanges);
        } else if (ranges.length === 0 && (oldText !== newText || op.tag !== 'insert')) {
          addAnchorChangeRecord(anchorRecords, newAnchor, newText);
        }
      }
    }

    const records = Array.from(exactByAnchor.values());
    for (const record of anchorRecords.values()) records.push(record);
    // A table whose lines changed and whose cells did not (its source was
    // re-spaced) has nothing to mark.
    for (const record of tableRecords.values()) {
      if (record.table.cells.length || record.table.cuts.length) records.push(record);
    }
    return records;
  }

  // Any number of agent writes between the user's turns accumulate at age 0;
  // aging happens on the logical clock (syncChangeAgeToStoreTurn), so a burst
  // of writes can't scroll its own first change off before the user looked.
  function recordMarkdownObservedChange(records) {
    if (records && records.length > 0) {
      const head = state.changeHighlightBatches[0];
      if (head && head.age === 0) head.records = head.records.concat(records);
      else state.changeHighlightBatches.unshift({ age: 0, records });
      startChangeFlash(records);
    } else {
      stopChangeFlash();
    }
  }

  // Bars age per user send: the store turn tick is the "I acted on this
  // state" signal (same clock as thread collapse). Level 0 = changed since
  // your last send, 1 = one send ago, 2 = two; then gone.
  function syncChangeAgeToStoreTurn(store) {
    if (!store || typeof store !== 'object') return;
    // A store born without a turn is at turn 0 (storeless docs baseline
    // there, so the first-ever send still ages).
    const turn = Number.isFinite(store.turn) ? store.turn : 0;
    if (state.changeClockTurn == null) {
      state.changeClockTurn = turn;
      return;
    }
    const delta = turn - state.changeClockTurn;
    if (delta <= 0) return;
    state.changeClockTurn = turn;
    state.changeHighlightBatches = state.changeHighlightBatches
      .map((batch) => ({ ...batch, age: batch.age + delta }))
      .filter((batch) => batch.age <= MARKDOWN_CHANGE_HIGHLIGHT_MAX_AGE && batch.records && batch.records.length > 0);
  }

  function normalizeChangeMatchText(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  function recordMatchesAnchorText(record, text) {
    const normalizedText = normalizeChangeMatchText(text);
    if (!normalizedText) return false;
    const anchorText = normalizeChangeMatchText(record.anchorText);
    if (anchorText && anchorText === normalizedText) return true;
    const snippets = Array.isArray(record.snippets) ? record.snippets : [];
    return snippets.length > 0 && snippets.every((snippet) => normalizedText.includes(normalizeChangeMatchText(snippet)));
  }

  function findArticleAnchorForSourceLine(article, line) {
    if (!article || !Number.isFinite(line)) return null;
    const anchors = getArticleAnchors(article);
    let nearestBefore = null;
    let nearestAfter = null;
    for (const anchor of anchors) {
      const start = Number(anchor.getAttribute('data-source-start-line'));
      const end = Number(anchor.getAttribute('data-source-end-line'));
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (start <= line && end >= line) return anchor;
      if (end < line && (!nearestBefore || end > Number(nearestBefore.getAttribute('data-source-end-line')))) {
        nearestBefore = anchor;
      }
      if (start > line && (!nearestAfter || start < Number(nearestAfter.getAttribute('data-source-start-line')))) {
        nearestAfter = anchor;
      }
    }
    return nearestAfter || nearestBefore;
  }

  function resolveChangeRecordAnchor(article, record) {
    if (!article || !record) return null;
    const direct = record.anchorId ? getArticleAnchorById(article, record.anchorId) : null;
    if (direct && recordMatchesAnchorText(record, getSearchableTextNodes(direct).text)) return direct;

    const anchorText = normalizeChangeMatchText(record.anchorText);
    if (anchorText) {
      for (const anchor of getArticleAnchors(article)) {
        if (normalizeChangeMatchText(getSearchableTextNodes(anchor).text) === anchorText) return anchor;
      }
    }

    const snippets = Array.isArray(record.snippets) ? record.snippets.map(normalizeChangeMatchText).filter(Boolean) : [];
    if (snippets.length > 0) {
      for (const anchor of getArticleAnchors(article)) {
        const text = normalizeChangeMatchText(getSearchableTextNodes(anchor).text);
        if (snippets.every((snippet) => text.includes(snippet))) return anchor;
      }
    }

    return findArticleAnchorForSourceLine(article, record.sourceStartLine) || direct;
  }

  function findNearestTextIndex(text, needle, hint) {
    if (!needle) return -1;
    let best = -1;
    let index = String(text || '').indexOf(needle);
    while (index !== -1) {
      if (best === -1 || Math.abs(index - hint) < Math.abs(best - hint)) best = index;
      index = String(text || '').indexOf(needle, index + 1);
    }
    return best;
  }

  function createTextRangesForRecord(anchor, record) {
    const text = getSearchableTextNodes(anchor).text;
    const ranges = [];
    for (const textRange of record.ranges || []) {
      const snippet = String(text.slice(textRange.start, textRange.end) || '');
      const expected = String(record.anchorText || '').slice(textRange.start, textRange.end);
      if (expected && snippet === expected) {
        const range = createTextRangeWithin(anchor, textRange.start, textRange.end);
        if (range) ranges.push(range);
        continue;
      }

      const index = findNearestTextIndex(text, expected, textRange.start);
      if (index >= 0) {
        const range = createTextRangeWithin(anchor, index, index + expected.length);
        if (range) ranges.push(range);
      }
    }
    return ranges;
  }

  function createFirstWordRangeForAnchor(anchor) {
    const text = getSearchableTextNodes(anchor).text;
    const match = /[A-Za-z0-9_]+/.exec(text);
    if (!match) return null;
    return createTextRangeWithin(anchor, match.index, match.index + match[0].length);
  }

  function createChangeHighlightRangesForArticle(article, record) {
    if (!article || !record) return [];
    const anchor = resolveChangeRecordAnchor(article, record);
    if (!anchor) return [];

    if (record.kind === 'anchor') {
      const ranges = createTextRangesForRecord(anchor, record);
      if (ranges.length > 0) return ranges;
      const range = createFirstWordRangeForAnchor(anchor);
      return range ? [range] : [];
    }

    return createTextRangesForRecord(anchor, record);
  }

  // What a table's record marks in `table` as it now stands: the cells that
  // changed, each with the change mark, and where something went the cells along
  // the seam it left (the row above's for a row, or the first row's for a
  // seam on the table's top edge; the cell that closed up for a cell). A later edit can have moved a row or changed the cell
  // again, so a cell is taken at its place while it still reads the same
  // there, else in its row where that row now is, and a seam between the two
  // rows it lay between; a mark that finds neither is dropped, never moved
  // to another cell.
  function tableChangeMarks(table, record) {
    const rows = Array.from(table.querySelectorAll('tr'));
    let texts = null;
    const rowTexts = () => texts || (texts = rows.map(rowTextOf));
    const nearest = (from, fits) => {
      let best = -1;
      for (let row = 0; row <= rows.length; row++) {
        if (fits(row) && (best < 0 || Math.abs(row - from) < Math.abs(best - from))) best = row;
      }
      return best;
    };
    const marks = [];
    for (const entry of record.table.cells) {
      let cell = rows[entry.row] && rows[entry.row].children[entry.col];
      if (!cell || cellText(cell) !== entry.text) {
        const row = nearest(entry.row, (at) => at < rows.length && rowTexts()[at] === entry.rowText);
        cell = row < 0 ? null : rows[row].children[entry.col];
      }
      if (!cell) continue;
      // A cell that only closed up where one went wears a seam on its left
      // edge, as a row that went leaves one under the row above.
      if (entry.closed) marks.push({ el: cell, cls: 'md-change-cut-left', record });
      else marks.push({ el: cell, cls: 'md-change-bar', record, entry });
    }
    for (const cut of record.table.cuts) {
      const row = nearest(cut.row, (at) => (cut.above == null ? at === 0 : rowTexts()[at - 1] === cut.above)
        && (cut.below == null ? at === rows.length : rowTexts()[at] === cut.below));
      const edge = row < 0 ? null : rows[row ? row - 1 : 0];
      for (const cell of edge ? edge.children : []) {
        marks.push({ el: cell, cls: row ? 'md-change-cut' : 'md-change-cut-top', record });
      }
    }
    return marks;
  }

  // What a change record marks in `article`: the block it changed, or in a
  // table the cells and seams (tableChangeMarks). A table that is new is a
  // block's record, and marks the table as any new block is marked.
  function changeMarksIn(article, record) {
    if (!article || !record) return [];
    let anchor = resolveChangeRecordAnchor(article, record);
    if (!record.table) return anchor ? [{ el: anchor, cls: 'md-change-bar', record }] : [];
    if (!anchor || anchor.tagName !== 'TABLE') {
      // The table changed again since, and its lines moved: its id may still be its own.
      anchor = record.anchorId ? getArticleAnchorById(article, record.anchorId) : null;
    }
    return anchor && anchor.tagName === 'TABLE' ? tableChangeMarks(anchor, record) : [];
  }

  // Where a record's change is, for showing it and for knowing it has been
  // seen: the highest thing it marks.
  function changeRecordSpot(article, record) {
    const marked = changeMarksIn(article, record).map((mark) => mark.el);
    if (marked.length < 2) return marked[0] || null;
    return marked.reduce((first, el) => (
      first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING ? el : first));
  }

  // Settled presentation of tracked changes: a thin gutter bar on each changed
  // block, in both spread pages — one shade, one bit ("changed recently, not
  // yet engaged"); batch age is retention only. A table is not marked whole:
  // the cells that changed are outlined (md-change-bar is the mark's class
  // there too, and outlineChangedCells its edges), and a blue line runs along
  // the seam where a row or a cell went. The in-text ranges appear on hover
  // (handleChangeBarHover), so reading stays quiet. Also rebuilds the
  // element → marks index the hover handler reads.
  const CHANGE_MARK_CLASSES = ['md-change-bar', 'md-change-cut', 'md-change-cut-top', 'md-change-cut-left'];
  const CHANGE_MARK_SELECTOR = CHANGE_MARK_CLASSES.map((cls) => `.${cls}`).join(', ');
  const CHANGE_EDGE_CLASSES = ['md-change-edge-t', 'md-change-edge-r', 'md-change-edge-b', 'md-change-edge-l'];

  // A changed cell is outlined, and cells that changed side by side share
  // one outline: a cell draws an edge only where the cell beyond it did not
  // change. A new row is then one box, a new column one box, and a lone cell
  // its own; an edge for every cell would rule the row into a line of boxes.
  function outlineChangedCells(cells) {
    const changed = new Set(cells);
    const grids = new Map(); // table → its rows of cells, and where each cell is
    const gridOf = (table) => {
      if (!grids.has(table)) {
        const rows = Array.from(table.querySelectorAll('tr')).map((row) => Array.from(row.children));
        const at = new Map();
        rows.forEach((row, r) => row.forEach((cell, c) => at.set(cell, [r, c])));
        grids.set(table, { rows, at });
      }
      return grids.get(table);
    };
    for (const cell of changed) {
      const table = cell.closest('table');
      const grid = table ? gridOf(table) : null;
      const place = grid && grid.at.get(cell);
      if (!place) continue;
      const [r, c] = place;
      const beyond = [
        grid.rows[r - 1] && grid.rows[r - 1][c],
        grid.rows[r][c + 1],
        grid.rows[r + 1] && grid.rows[r + 1][c],
        grid.rows[r][c - 1],
      ];
      CHANGE_EDGE_CLASSES.forEach((cls, side) => cell.classList.toggle(cls, !changed.has(beyond[side])));
    }
  }
  function updateChangeHighlights() {
    clearChangeHoverHighlight();
    state.changeHoverEl = null;
    state.changeBarRecords = new Map();
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article) continue;
      for (const el of article.querySelectorAll(CHANGE_MARK_SELECTOR)) {
        el.classList.remove(...CHANGE_MARK_CLASSES, ...CHANGE_EDGE_CLASSES, 'md-change-age-1', 'md-change-age-2');
      }
    }
    const ages = new Map();
    for (const batch of state.changeHighlightBatches) {
      for (const record of batch.records || []) {
        for (const article of [state.article, state.secondaryArticle]) {
          for (const mark of changeMarksIn(article, record)) {
            const prev = ages.get(mark.el);
            if (prev == null || batch.age < prev) ages.set(mark.el, batch.age);
            mark.el.classList.add(mark.cls);
            if (mark.cls !== 'md-change-bar') continue;
            if (!state.changeBarRecords.has(mark.el)) state.changeBarRecords.set(mark.el, []);
            state.changeBarRecords.get(mark.el).push(mark);
          }
        }
      }
    }
    for (const [el, age] of ages) {
      if (age === 1) el.classList.add('md-change-age-1');
      else if (age >= 2) el.classList.add('md-change-age-2');
    }
    outlineChangedCells(Array.from(ages.keys())
      .filter((el) => el.classList.contains('md-change-bar') && (el.tagName === 'TD' || el.tagName === 'TH')));
  }

  function getCurrentSelectionContextResult() {
    if (!isOpen()) return { context: null, reason: 'closed' };
    const selection = window.getSelection && window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return { context: null, reason: 'empty' };
    }

    if (!String(selection.toString() || '').trim()) return { context: null, reason: 'empty' };

    const range = selection.getRangeAt(0);
    if (!isNodeInsideMarkdown(range.startContainer) || !isNodeInsideMarkdown(range.endContainer)) {
      return { context: null, reason: 'outside' };
    }

    const startAnchor = getAnchorForNode(range.startContainer);
    const endAnchor = getAnchorForNode(range.endContainer);
    if (!startAnchor || !endAnchor) return { context: null, reason: 'outside' };
    if (isInSecondaryPane(startAnchor) !== isInSecondaryPane(endAnchor)) {
      return { context: null, reason: 'multiPane' };
    }

    // Whole words, without the spaces beside them (word-snap.js).
    const { start: selectionStart, end: selectionEnd } = snapSpan(startAnchor,
      getTextOffsetWithin(startAnchor, range.startContainer, range.startOffset),
      endAnchor, getTextOffsetWithin(endAnchor, range.endContainer, range.endOffset));
    const snapped = spanRange(startAnchor, selectionStart, endAnchor, selectionEnd);
    const selectedText = snapped ? snapped.toString().trim() : '';
    if (!selectedText) return { context: null, reason: 'empty' };
    const multiBlock = startAnchor !== endAnchor;
    const targetKind = isBroadMarkdownSelection({ selectedText, multiBlock }) ? 'passage' : 'selection';
    return {
      context: {
        target: startAnchor,
        anchorId: getAnchorIdForTarget(startAnchor),
        endAnchorId: getAnchorIdForTarget(endAnchor),
        selectedText,
        selectionStart,
        selectionEnd,
        targetKind,
        sourceStartLine: getTargetSourceStartLine(startAnchor),
        pane: isInSecondaryPane(startAnchor) ? 'right' : 'left',
        rect: getRangeEndRect(snapped),
      },
      reason: null,
      range: snapped,
    };
  }

  // A live range over a span given as text offsets in two blocks (the
  // struck-free offset space selections use), or null.
  function spanRange(startAnchor, start, endAnchor, end) {
    if (startAnchor === endAnchor && end <= start) return null;
    const from = getTextPositionWithin(startAnchor, start);
    // The end stays at the close of its word's text node: placed at the start
    // of the next node instead, a range can cross a table cell's boundary,
    // and the selection's text then gains the cell's line break.
    const segments = getSearchableTextNodes(endAnchor).nodes;
    const close = segments.find((part) => end > part.start && end <= part.end);
    const to = close ? { node: close.node, offset: end - close.start } : getTextPositionWithin(endAnchor, end);
    if (!from || !to) return null;
    try {
      const range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      return range;
    } catch {
      return null;
    }
  }

  function getCurrentSelectionContext() {
    return getCurrentSelectionContextResult().context;
  }

  function showMultiPaneSelectionError() {
    if (typeof showToast === 'function') {
      showToast('Select within one markdown pane to comment');
    }
  }

  function clearSelectionHighlights() {
    const highlights = window.CSS && window.CSS.highlights;
    if (!highlights || typeof highlights.delete !== 'function') return;
    highlights.delete('md-comment-selection');
    highlights.delete('md-queued-selection');
  }

  // The words being commented on now: a drag in progress, the armed
  // selection, or the one whose composer is open.
  function getSelectionHighlightRecords() {
    const records = [];
    if (state.vdrag && state.vdrag.active && state.vdrag.record) {
      records.push(state.vdrag.record);
    }
    // An armed cell, and one whose card is open, wears the block's wash on
    // its box (washTarget), not a selection's yellow on its words.
    if (state.activeCard && isMarkdownSelectionKind(state.activeCard.targetKind)) {
      if (!state.activeCard.cell) records.push(state.activeCard);
    } else if (state.activeSelection && state.activeSelection.selectedText && !state.activeSelection.cell) {
      records.push(state.activeSelection);
    }
    return records;
  }

  function getQueuedSelectionRecords() {
    return state.queuedComments.filter((comment) => isMarkdownSelectionKind(comment.targetKind) && comment.selectedText);
  }

  // A queued mark under its pointer lifts its words to the full yellow, so
  // a mark is paired with its words when several rest under one block.
  function liftQueuedWords(comment) {
    if (state.liftedQueuedComment === comment) return;
    state.liftedQueuedComment = comment;
    updateSelectionHighlights();
  }

  function isMarkdownSelectionKind(kind) {
    return kind === 'selection' || kind === 'passage';
  }

  function getSearchableTextLength(anchor) {
    return getSearchableTextNodes(anchor).text.length;
  }

  function createSelectionHighlightRangesForArticle(article, record) {
    const startAnchorId = record.anchorId || getAnchorIdForTarget(record.target);
    if (!article || !startAnchorId) return [];

    const endAnchorId = record.endAnchorId || startAnchorId;
    const anchors = getArticleAnchors(article);
    const startIndex = anchors.findIndex((anchor) => getAnchorIdForTarget(anchor) === startAnchorId);
    const endIndex = anchors.findIndex((anchor) => getAnchorIdForTarget(anchor) === endAnchorId);
    if (startIndex < 0 || endIndex < 0 || endIndex < startIndex) return [];

    const startOffset = Number.isFinite(record.selectionStart) ? Math.max(0, record.selectionStart) : 0;
    const fallbackEndOffset = startOffset + String(record.selectedText || '').length;
    const endOffset = Number.isFinite(record.selectionEnd) ? Math.max(0, record.selectionEnd) : fallbackEndOffset;

    if (startIndex === endIndex) {
      const range = createTextRangeWithin(anchors[startIndex], startOffset, endOffset);
      return range ? [range] : [];
    }

    const ranges = [];
    for (let index = startIndex; index <= endIndex; index++) {
      const anchor = anchors[index];
      const start = index === startIndex ? startOffset : 0;
      const end = index === endIndex ? endOffset : getSearchableTextLength(anchor);
      const range = createTextRangeWithin(anchor, start, end);
      if (range) ranges.push(range);
    }
    return ranges;
  }

  function createSelectionHighlightRanges(record) {
    if (!record || !record.selectedText) return [];
    const ranges = [];
    for (const article of [state.article, state.secondaryArticle]) {
      ranges.push(...createSelectionHighlightRangesForArticle(article, record));
    }
    return ranges;
  }

  function canUseSelectionHighlights() {
    const highlights = window.CSS && window.CSS.highlights;
    return !!(
      highlights
      && typeof highlights.set === 'function'
      && typeof highlights.delete === 'function'
      && typeof window.Highlight === 'function'
    );
  }

  function showSelectionHighlightError() {
    if (typeof showToast === 'function') {
      showToast('Selection highlight is not supported in this runtime');
    }
  }

  function canHighlightSelectionRecord(record) {
    if (!canUseSelectionHighlights()) return false;
    return createSelectionHighlightRanges(record).length > 0;
  }

  function updateSelectionHighlights() {
    syncWaitingCellMarks(); // they follow what the highlights follow: the queue, and each render
    if (!canUseSelectionHighlights()) return false;
    const highlights = window.CSS.highlights;

    const ranges = [];
    const queuedRanges = [];
    for (const record of getSelectionHighlightRecords()) {
      ranges.push(...createSelectionHighlightRanges(record));
    }
    for (const record of getQueuedSelectionRecords()) {
      const lifted = record === state.liftedQueuedComment;
      (lifted ? ranges : queuedRanges).push(...createSelectionHighlightRanges(record));
    }

    try {
      for (const [name, list, priority] of [['md-comment-selection', ranges, 1], ['md-queued-selection', queuedRanges, 0]]) {
        if (!list.length) { highlights.delete(name); continue; }
        const highlight = new window.Highlight(...list);
        highlight.priority = priority; // where they overlap, the words being written about show
        highlights.set(name, highlight);
      }
      return true;
    } catch {
      showSelectionHighlightError();
      return false;
    }
  }

  function activateSelectionFromDom() {
    const result = getCurrentSelectionContextResult();
    if (!result.context) {
      if (result.reason === 'multiPane') showMultiPaneSelectionError();
      return false;
    }
    // The live selection becomes the snapped one, so the highlight, the
    // quote, and a ⌫ over it all take the same whole words.
    const sel = window.getSelection && window.getSelection();
    if (sel && result.range) {
      sel.removeAllRanges();
      sel.addRange(result.range);
    }
    return activateSelectionFromRecord(result.context);
  }

  // Arms a selection record — from the native path above or built by the
  // virtual drag (document-space, possibly spanning pages).
  function activateSelectionFromRecord(selection) {
    if (!selection) return false;
    if (!canHighlightSelectionRecord(selection)) {
      showSelectionHighlightError();
      return false;
    }

    collapseThreadReply(); // a selection elsewhere is a click-away for an open reply
    if (state.activeCard) {
      if (getActiveMarkdownCommentText()) {
        queueActiveMarkdownCommentDraft();
      } else {
        closeActiveCard({ restoreQueuedDraft: !!state.activeCard.queueMode });
        clearActiveTarget();
      }
    }

    setActiveTarget(selection.target, { selection });
    return true;
  }

  function handleSelectionMouseup(event) {
    if (event.target && event.target.closest && event.target.closest('.md-comment-card, .md-queued-comment-card')) {
      return;
    }
    setTimeout(() => {
      // A selection inside the open edit is the edit's own: ⌫ or typing acts
      // on it there (the surface snaps it to whole words).
      const sel = window.getSelection && window.getSelection();
      const surface = state.editing && state.editing.el;
      if (surface && sel && sel.rangeCount && (surface.contains(sel.getRangeAt(0).startContainer)
        || surface.contains(sel.getRangeAt(0).endContainer))) return;
      activateSelectionFromDom();
    }, 0);
  }

  const SENTENCE_SCOPE = 'p,h1,h2,h3,h4,h5,h6,li,td,th';

  function selectSentenceAtPoint(point) {
    const article = point.pane === 'right' ? state.secondaryArticle : state.article;
    const anchor = getArticleAnchorById(article, point.anchorId);
    const position = getTextPositionWithin(anchor, point.offset);
    if (!position || position.node.parentElement.closest('pre')) return false;
    const scope = position.node.parentElement.closest(SENTENCE_SCOPE);
    if (!scope || !article.contains(scope)) return false;
    const { text, nodes } = getSearchableTextNodes(scope);
    const index = nodes.findIndex((part) => part.node === position.node);
    if (index < 0) return false;
    // A tight list item can contain nested lists. Stay in the clicked prose
    // run, never taking the nested item's text as the rest of this sentence.
    const sameScope = (part) => part.node.parentElement.closest(SENTENCE_SCOPE + ',pre') === scope;
    let first = index;
    let last = index;
    while (first > 0 && sameScope(nodes[first - 1])) first--;
    while (last + 1 < nodes.length && sameScope(nodes[last + 1])) last++;
    const start = nodes[first].start;
    const end = nodes[last].end;
    const protectedRanges = nodes.slice(first, last + 1)
      .filter((part) => part.node.parentElement.closest('code'))
      .map((part) => ({ start: part.start - start, end: part.end - start }));
    const sentence = findSentenceRange(text.slice(start, end),
      nodes[index].start + position.offset - start, protectedRanges);
    if (!sentence) return false;
    const range = createTextRangeWithin(scope, start + sentence.start, start + sentence.end);
    const selection = window.getSelection && window.getSelection();
    if (!range || !selection) return false;
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }

  // ---- Virtual drag selection. A native drag can only live inside one
  // article copy, so the viewer owns the drag: the two open pages read as one
  // sheet (the fold is just distance under the sweep), and pressing past a
  // page's top or bottom edge turns the page — crossing flips, hovering
  // doesn't, so the first and last lines never fight a flip zone and a held
  // press never turns more than once: the crossing is spent after its turn,
  // and turning again takes another push past the edge. The record is
  // document-space (anchor + offset pairs, ordered by document position, so
  // a backward sweep is a first-class selection); the highlight paints it
  // into both articles, so it survives every flip.
  const VDRAG_THRESHOLD = 5;
  const VDRAG_FLIP_GRACE_MS = 260;
  let vdragPaintRaf = 0;

  function resolveArticlePoint(x, y) {
    let range = null;
    try { range = document.caretRangeFromPoint(x, y); } catch { return null; }
    if (!range || !range.startContainer) return null;
    const node = range.startContainer;
    const el = node.nodeType === 3 ? node.parentElement : node;
    if (!el || !el.closest) return null;
    if (el.closest(PAGE_CHROME)) return null;
    const anchor = el.closest('[data-md-anchor-id]');
    if (!anchor || !state.spreadLayout || !state.spreadLayout.contains(anchor) || !anchor.contains(node)) return null;
    return {
      anchorId: anchor.getAttribute('data-md-anchor-id'),
      offset: getTextOffsetWithin(anchor, node, range.startOffset),
      pane: isInSecondaryPane(anchor) ? 'right' : 'left',
    };
  }

  function buildVirtualSelectionRecord(a, b) {
    if (!a || !b || !state.article) return null;
    const anchors = getArticleAnchors(state.article);
    const idxOf = (id) => anchors.findIndex((el) => getAnchorIdForTarget(el) === id);
    const ai = idxOf(a.anchorId);
    const bi = idxOf(b.anchorId);
    if (ai < 0 || bi < 0) return null;
    const backward = bi < ai || (bi === ai && b.offset < a.offset);
    const start = backward ? b : a;
    const end = backward ? a : b;
    const startIdx = backward ? bi : ai;
    const endIdx = backward ? ai : bi;
    // Whole words, without the spaces beside them (word-snap.js); live, so
    // the highlight shows what the comment or edit will take.
    const { start: selectionStart, end: selectionEnd } = snapSpan(anchors[startIdx], start.offset, anchors[endIdx], end.offset);
    const parts = [];
    for (let i = startIdx; i <= endIdx; i++) {
      const text = getSearchableTextNodes(anchors[i]).text;
      parts.push(text.slice(i === startIdx ? selectionStart : 0, i === endIdx ? selectionEnd : text.length));
    }
    const selectedText = parts.join('\n').trim();
    if (!selectedText) return null;
    const multiBlock = startIdx !== endIdx;
    return {
      target: anchors[startIdx],
      anchorId: getAnchorIdForTarget(anchors[startIdx]),
      endAnchorId: getAnchorIdForTarget(anchors[endIdx]),
      selectedText,
      selectionStart,
      selectionEnd,
      targetKind: isBroadMarkdownSelection({ selectedText, multiBlock }) ? 'passage' : 'selection',
      sourceStartLine: getTargetSourceStartLine(anchors[startIdx]),
      // Where the drag currently is — the composer seats at the passage END,
      // on the page the reader finished on.
      pane: b.pane,
      rect: null,
    };
  }

  // A selection's ends snapped to whole words, each within its own block's
  // text (the struck-free offset space selections use). In a code block the
  // spaces at an end stay: a line's indentation is part of what a copy
  // pastes.
  function snapSpan(startAnchor, startOffset, endAnchor, endOffset) {
    const code = (anchor) => !!(anchor.closest && anchor.closest('pre')) || anchor.tagName === 'PRE';
    const start = snapStart(getSearchableTextNodes(startAnchor).text, startOffset, { trim: !code(startAnchor) });
    const end = snapEnd(getSearchableTextNodes(endAnchor).text, endOffset, { trim: !code(endAnchor) });
    return { start, end };
  }

  function spreadEdges() {
    const left = viewportRectOf(state.primaryPane);
    const right = viewportRectOf(state.secondaryPane);
    if (!left && !right) return null;
    return {
      top: Math.min(left ? left.top : Infinity, right ? right.top : Infinity),
      bottom: Math.max(left ? left.bottom : -Infinity, right ? right.bottom : -Infinity),
    };
  }

  function scheduleVdragPaint() {
    if (vdragPaintRaf) return;
    vdragPaintRaf = requestAnimationFrame(() => {
      vdragPaintRaf = 0;
      const drag = state.vdrag;
      if (!drag || !drag.active) return;
      drag.record = buildVirtualSelectionRecord(drag.start, drag.focus || drag.start);
      updateSelectionHighlights();
    });
  }

  // After a turn the endpoint rests at the first line the turn revealed, so
  // the selection reads continuously onto the visible spread and releasing
  // right away selects only to the top (or, backward, the bottom) of the new
  // page — never more.
  function snapVdragFocusToRevealedPage(drag, direction) {
    const pane = direction > 0 || onePage() ? state.primaryPane : state.secondaryPane;
    const vp = viewportRectOf(pane);
    if (!vp) return;
    const inset = Math.min(getRenderedLineHeight(), 24) / 2;
    const y = direction > 0 ? vp.top + inset : vp.bottom - inset;
    for (const x of [vp.left + 40, (vp.left + vp.right) / 2, vp.right - 40]) {
      const point = resolveArticlePoint(x, y);
      if (point) { drag.focus = point; return; }
    }
  }

  // A full-screen view has no page to turn: held past its top or bottom
  // edge, the drag scrolls it, and the selection's end rides the edge.
  const VDRAG_SCROLL_MS = 40;
  const VDRAG_SCROLL_PX = 26;
  function updateVdragScroll(drag, beyond) {
    drag.scrollDir = beyond;
    if (!beyond) {
      if (drag.scrollTimer) { clearInterval(drag.scrollTimer); drag.scrollTimer = null; }
      return;
    }
    if (drag.scrollTimer) return;
    drag.scrollTimer = setInterval(() => {
      const vp = viewportRectOf(state.primaryPane);
      if (state.vdrag !== drag || !fullViewState() || !drag.scrollDir || !vp) {
        clearInterval(drag.scrollTimer);
        drag.scrollTimer = null;
        return;
      }
      state.primaryPane.scrollTop += drag.scrollDir * VDRAG_SCROLL_PX;
      const table = focusedTable();
      const head = table && table.tHead ? table.tHead.offsetHeight : 0;
      const x = Math.max(vp.left + 8, Math.min(drag.x, vp.right - 8));
      const y = drag.scrollDir > 0 ? vp.bottom - 10 : vp.top + head + 10;
      const point = resolveArticlePoint(x, y);
      if (point) {
        drag.focus = point;
        scheduleVdragPaint();
      }
    }, VDRAG_SCROLL_MS);
  }

  function updateVdragFlip(drag, beyond) {
    if (fullViewState()) { updateVdragScroll(drag, beyond); return; }
    if (!beyond) {
      drag.flipDir = 0;
      drag.flipSpent = 0;
      if (drag.flipTimer) { clearTimeout(drag.flipTimer); drag.flipTimer = null; }
      return;
    }
    if (drag.flipSpent === beyond) return; // one turn per crossing
    if (drag.flipDir === beyond && drag.flipTimer) return; // grace pending
    drag.flipDir = beyond;
    if (drag.flipTimer) clearTimeout(drag.flipTimer);
    drag.flipTimer = setTimeout(() => {
      drag.flipTimer = null;
      if (state.vdrag !== drag || drag.flipDir !== beyond) return;
      flipSpread(beyond);
      drag.flipSpent = beyond;
      // Snap a frame later: the flip's scroll fires the async page-alignment
      // pass (whole-line top nudge, bottom trim), and the parked endpoint
      // should read the settled first line, not the pre-nudge one.
      requestAnimationFrame(() => {
        if (state.vdrag !== drag) return;
        snapVdragFocusToRevealedPage(drag, beyond);
        scheduleVdragPaint();
      });
    }, VDRAG_FLIP_GRACE_MS);
  }

  function handleVdragMove(event) {
    const drag = state.vdrag;
    if (!drag) return;
    if (!drag.active) {
      const dx = event.clientX - drag.x0;
      const dy = event.clientY - drag.y0;
      if (dx * dx + dy * dy < VDRAG_THRESHOLD * VDRAG_THRESHOLD) return;
      drag.active = true;
      const s = window.getSelection && window.getSelection();
      if (s && s.removeAllRanges) try { s.removeAllRanges(); } catch {}
      if (state.spreadLayout) state.spreadLayout.classList.add('md-vdrag');
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    const edges = spreadEdges();
    const beyond = edges ? (event.clientY < edges.top ? -1 : (event.clientY > edges.bottom ? 1 : 0)) : 0;
    updateVdragFlip(drag, beyond);
    if (beyond === 0) {
      const point = resolveArticlePoint(event.clientX, event.clientY);
      if (point) {
        drag.focus = point;
        scheduleVdragPaint();
      }
    }
    event.preventDefault();
  }

  function releaseVdrag(drag) {
    state.vdrag = null;
    document.removeEventListener('mousemove', handleVdragMove, true);
    document.removeEventListener('mouseup', handleVdragUp, true);
    if (drag.flipTimer) clearTimeout(drag.flipTimer);
    if (drag.scrollTimer) clearInterval(drag.scrollTimer);
    if (state.spreadLayout) state.spreadLayout.classList.remove('md-vdrag');
  }

  // The release already acted; the click it produces must not act again.
  function swallowClick() {
    state.vdragConsumedClick = true;
    setTimeout(() => { state.vdragConsumedClick = false; }, 0);
  }

  function cancelVdrag() {
    const drag = state.vdrag;
    if (!drag) return false;
    const wasActive = drag.active;
    releaseVdrag(drag);
    if (wasActive) {
      swallowClick();
      updateSelectionHighlights();
    }
    return wasActive;
  }

  function handleVdragUp() {
    const drag = state.vdrag;
    if (!drag) return;
    releaseVdrag(drag);
    if (!drag.active) return; // a plain click: the click event handles it
    swallowClick();
    const record = buildVirtualSelectionRecord(drag.start, drag.focus || drag.start);
    updateSelectionHighlights(); // drop the live-drag paint
    if (record) activateSelectionFromRecord(record);
  }

  function handleVdragDown(event) {
    // A press is the reader's: the column lets go of the block it held.
    if (state.columnFocus) state.columnFocus.hold = null;
    if (event.button !== 0 || state.vdrag || !band.isOpen()) return;
    // The second press of a double click beside the text asks for the column
    // (handleArticleDoubleClick); it selects no word of the line it is level
    // with.
    if (event.detail === 2 && !state.editing && !state.tableFocus && blockBeside(event)) {
      event.preventDefault();
      return;
    }
    if (event.target && event.target.closest
      && event.target.closest(PAGE_CHROME)) return;
    const point = resolveArticlePoint(event.clientX, event.clientY);
    if (state.editing && !carryPressPastEdit(event, point)) return;
    if (!point) return;
    // Override only the third unmodified press in prose, before the browser
    // expands it to a paragraph. The existing mouseup/click path arms that
    // exact selection for comment/copy/edit. Moving still starts the same
    // virtual drag from the actual press point, including cross-page drags.
    if (event.detail === 3 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
      && !(event.target.closest && event.target.closest('del.md-pending-del, ins.md-pending-ins'))
      && selectSentenceAtPoint(point)) event.preventDefault();
    state.vdrag = {
      x0: event.clientX,
      y0: event.clientY,
      start: point,
      focus: point,
      active: false,
      flipTimer: null,
      flipDir: 0,
      flipSpent: 0,
      record: null,
    };
    document.addEventListener('mousemove', handleVdragMove, true);
    document.addEventListener('mouseup', handleVdragUp, true);
  }

  // A press outside the live surface ends the edit (the surface and its strip
  // stop their own presses short of here). Left to the browser, the blur
  // commits mid-press, and the commit's re-layout detaches the pressed node:
  // the click never lands, so no caret, and the keyboard is back on the
  // prompt. The editing strip folding to its resting row also moves the text
  // under the pointer. So the press resolves on the layout it was aimed at,
  // the edit commits, and the press lands on the fresh layout by its logical
  // spot. Returns whether the press goes on to start a drag.
  function carryPressPastEdit(event, point) {
    const session = state.editing;
    const pressed = pressedBlock(event);
    if (!pressed || !state.spreadLayout || !state.spreadLayout.contains(pressed)) return false;
    event.preventDefault(); // focus stays on the surface until the commit hands it on
    document.addEventListener('mouseup', swallowClick, { capture: true, once: true });
    const anchorId = getAnchorIdForTarget(pressed);
    const offset = point && point.anchorId === anchorId ? point.offset : null;
    const caret = clickCaretOffset(pressed, event.clientX, event.clientY);
    const mark = event.target.closest('del.md-pending-del, ins.md-pending-ins');
    const imageIndex = imageIndexInBlock(pressed, event.target.closest('img'));
    // Gap or mark, read before the commit moves the text under the pointer.
    const gap = !mark && imageIndex < 0 && event.detail <= 1
      ? gapOffsetAt(pressed, event.clientX, event.clientY)
      : null;
    const cellIndex = cellIndexOf(pressed, cellOf(event.target, pressed));
    // In the margin before the edited block itself: the edit goes on, at its
    // start.
    if (pressed === session.el && gap != null && !pressed.contains(event.target)) {
      session.el.focus({ preventScroll: true });
      showGapCaret(session, gap);
      return false;
    }
    // The edited block's other copy: the edit goes on there. In a table the
    // edit is one cell's, so only that cell's other copy carries it on; a
    // press on another cell, in either copy, ends it as a press on another
    // block does.
    if (anchorId === session.anchorId && pressed !== session.el && (!session.cell || sameCell(cellIndex, session.cell))) {
      handoverEditingSession(pressed, gap != null ? gap : (offset != null ? offset : getSearchableTextLength(pressed)));
      if (gap != null) showGapCaret(session, gap);
      updateEditingStripSeat();
      return false;
    }
    const link = event.target.closest('a[href]');
    const article = isInSecondaryPane(pressed) ? state.secondaryArticle : state.article;
    commitBlockEditor();
    if (link && isFollowModifier(event)) {
      followLink(link);
      return false;
    }
    let target = getArticleAnchorById(article, anchorId);
    if (!target) return false;
    // The fold can carry the pressed line across the seam, into the other copy.
    if (offset != null && !caretOffsetVisible(target, offset)) {
      const twin = getCounterpartAnchorElement(target);
      if (twin && caretOffsetVisible(twin, offset)) target = twin;
    }
    // A mark or a gap edits on; anything else arms the block for a comment.
    if ((mark || gap != null) && openEditorAt(target, gap != null ? gap : caret, { gap: gap != null })) return false;
    const image = imageIndex >= 0 ? target.querySelectorAll('img')[imageIndex] : null;
    armBlock(target, { link, image, cell: cellAt(target, cellIndex) });
    return !!point;
  }

  // offsetTop of an element of the left page, from the pane's padding edge:
  // the article holds the cell notes laid over it (position: relative), so it
  // is its children's offsetParent, and its own offset is added back.
  function contentOffsetTop(element) {
    if (!element) return 0;
    const top = element.offsetTop || 0;
    return state.article && element.offsetParent === state.article ? top + (state.article.offsetTop || 0) : top;
  }

  function getProjectedOffsetTop(element) {
    if (!element) return 0;
    if (state.secondaryArticle && state.secondaryArticle.contains(element)) {
      const primary = element.getAttribute && element.getAttribute('data-md-anchor-id')
        ? getAnchorElement({ id: element.getAttribute('data-md-anchor-id') })
        : null;
      if (primary) return contentOffsetTop(primary);
      const secondaryTop = element.offsetTop || 0;
      return secondaryTop;
    }
    return contentOffsetTop(element);
  }

  // Off-grid fit: nudge the shared scrollTop the minimum needed so the span
  // [spanTop, spanBottom] (article offsets) sits inside the given page's
  // window — either edge, so a span cut by the page top pulls back into view
  // the same as one cut by the bottom. The grid follows the scroll.
  function fitSpanOnPane(spanTop, spanBottom, pane) {
    if (!state.primaryPane || fullViewState()) return;
    // Full page height for the fit arithmetic (the flipSpread idiom): a bottom
    // trim left by the previous alignment pass would shrink both the window and
    // the page advance here, mis-aiming the fit by up to a line.
    state.primaryPane.style.height = '';
    if (state.secondaryPane) state.secondaryPane.style.height = '';
    const paneHeight = state.primaryPane.clientHeight || 0;
    const pageAdvance = getSpreadPageAdvance();
    if (!paneHeight || !pageAdvance) return;
    const margin = 14;
    // The whole-line top nudge in syncSecondaryPane shifts content down by up
    // to a line AFTER this fit, so the bottom needs that much extra clearance
    // or the fitted span still ends up cut at the page bottom.
    const bottomMargin = margin + getRenderedLineHeight();
    const base = pane === 'right' ? pageAdvance : 0;
    // The scrollTops that keep the span inside both margins: at most topFit
    // (its top below the top margin), at least bottomFit (its bottom above
    // the bottom one).
    const topFit = spanTop - base - margin;
    const bottomFit = spanBottom - base - paneHeight + bottomMargin;
    let nextScrollTop = state.primaryPane.scrollTop;
    if (bottomFit > topFit) {
      // Taller than that window: no scrollTop meets both, and correcting
      // whichever edge is out pushes the other out, so a composer refitting
      // on every keystroke bounced its card between the two. Settle on one
      // placement: the top margin while the whole span still clears a plain
      // bottom margin, else the bottom, where the composer is typing.
      nextScrollTop = spanBottom - spanTop <= paneHeight - 2 * margin ? topFit : bottomFit;
    } else if (nextScrollTop > topFit) {
      nextScrollTop = topFit;
    } else if (nextScrollTop < bottomFit) {
      nextScrollTop = bottomFit;
    }
    nextScrollTop = Math.max(0, nextScrollTop);
    if (nextScrollTop !== state.primaryPane.scrollTop) {
      state.primaryPane.scrollTop = nextScrollTop;
      state.spreadGridTop = nextScrollTop; // keep the grid with the scrolled fit
    }
    syncSecondaryPane();
  }

  function fitActiveCommentCard({ opening = false } = {}) {
    if (!state.activeCard || !state.primaryPane) return;
    if (state.tableFocus) {
      // A cell's composer lies in the gap under its row, which grows with it.
      syncCellGaps();
      if (state.activeCard.card.classList.contains('md-in-gap')) revealCellGapInFullView(state.activeCard.card);
      else seatCardInTableFocus({ opening, reveal: true });
      return;
    }
    if (state.columnFocus) {
      // The composer lies under its block as on a page, and the column
      // scrolls it into view: a cell's with its cell.
      syncCellGaps();
      const card = state.activeCard.card;
      if (card.classList.contains('md-in-gap')) revealCellGapInFullView(card);
      else revealInFullView(card.getBoundingClientRect());
      return;
    }
    updateBottomSpacer();
    syncCellGaps(); // a cell's composer is measured where it lies, under its row
    // The editor height is intentionally capped, so normal panes can fit the
    // active card. Tiny/pathological panes rely on textarea internal scroll.
    const { card, pane } = state.activeCard;
    const cardTop = getProjectedOffsetTop(card);
    fitSpanOnPane(cardTop, cardTop + card.offsetHeight, pane);
  }

  function paneOf(el) {
    return isInSecondaryPane(el) ? state.secondaryPane : state.primaryPane;
  }

  // state.primaryPane / state.secondaryPane ARE the .md-page-viewport
  // elements — the clipping boxes whose client rect is a page's window.
  function viewportRectOf(pane) {
    if (!pane || typeof pane.getBoundingClientRect !== 'function') return null;
    const rect = pane.getBoundingClientRect();
    return rect.height > 0 ? rect : null;
  }

  // Client rect of the character just before the offset — a collapsed range
  // reports an empty rect, a one-char range always measures. The char BEFORE:
  // a struck trail sits after the caret and is filtered out, so the char at
  // the offset itself is the trail's far end, stationary while a backward
  // erase walks the caret up; the preceding char hugs the caret in both
  // directions (it is the just-typed char when typing forward).
  function rectForTextOffset(el, offset) {
    const len = getSearchableTextLength(el);
    if (len <= 0) return null;
    const start = Math.max(0, Math.min(offset - 1, len - 1));
    const range = createTextRangeWithin(el, start, Math.min(start + 1, len));
    if (!range) return null;
    const rect = range.getBoundingClientRect();
    return rect && rect.height > 0 ? rect : null;
  }

  function caretOffsetVisible(el, offset) {
    const vp = viewportRectOf(paneOf(el));
    if (!vp) return false;
    const rect = rectForTextOffset(el, offset);
    if (!rect) return false;
    return rect.top >= vp.top - 1 && rect.bottom <= vp.bottom + 1;
  }

  // The caret is logical; the page turns to serve it — never a scroll (strict
  // paging holds; the flip is the app's one motion). When typing or erasing
  // walks the caret off the visible part of its copy: if the same spread's
  // other page renders that text (the fold), the session hands over across
  // it; otherwise the spread flips one turn toward the caret and lands on
  // whichever copy now renders it.
  function followEditingCaret() {
    const session = state.editing;
    if (!session || session.mode !== 'rendered' || !state.primaryPane) return;
    const s = window.getSelection && window.getSelection();
    if (!s || !s.rangeCount) return;
    const range = s.getRangeAt(0);
    if (!session.el.contains(range.startContainer)) return;
    const offset = getTextOffsetWithin(session.el, range.startContainer, range.startOffset);
    if (fullViewState()) {
      // No page to turn: the view scrolls the caret out from under the
      // table's header row and the docked note.
      updateEditingStripSeat();
      revealInFullView(rectForTextOffset(session.el, offset), session.strip);
      return;
    }
    if (caretOffsetVisible(session.el, offset)) {
      updateEditingStripSeat();
      return;
    }
    const counterpart = getCounterpartAnchorElement(session.el);
    if (counterpart && caretOffsetVisible(counterpart, offset)) {
      handoverEditingSession(counterpart, offset);
      updateEditingStripSeat();
      return;
    }
    const vp = viewportRectOf(paneOf(session.el));
    const rect = rectForTextOffset(session.el, offset);
    if (!vp || !rect) return;
    flipSpread(rect.top < vp.top ? -1 : 1);
    if (counterpart && caretOffsetVisible(counterpart, offset)) {
      handoverEditingSession(counterpart, offset);
    } else if (caretOffsetVisible(session.el, offset)) {
      setCaretWithin(session.el, offset);
    }
    updateEditingStripSeat();
  }

  // The block's two copies are one logical surface: the session rides
  // whichever copy renders the page the caret is on. The mirror keeps them
  // identical, so a handover is a role swap — wire the other copy, unwire
  // this one, park the caret at the same text offset.
  function handoverEditingSession(toEl, caretOffset) {
    const session = state.editing;
    if (!session || !toEl || toEl === session.el) return;
    const fromEl = session.el;
    if (session.unwire) session.unwire();
    session.el = toEl; // before focus: the blur guards read it
    session.unwire = wireEditingSurface(toEl);
    wireEditingMirror(session, toEl, fromEl);
    try { toEl.focus({ preventScroll: true }); } catch {}
    setCaretWithin(toEl, caretOffset);
  }

  // The bubble never leaves the reader: it keeps its flow seat under the
  // block while that seat is on a page, and pins to an edge of the edited
  // page when the block's tail is a page away from the caret — the edge
  // OPPOSITE the caret, so it never covers the text being struck. Never
  // moved while its note has focus (moving a focused field would blur-commit).
  // Wherever it ends up, its blank in the other copy follows (below).
  function updateEditingStripSeat() {
    seatEditingStrip();
    syncEditingStripSpacer(state.editing);
  }

  // The strip lives in ONE article copy. The two copies are laid out as one
  // document — the right page is the other copy shown one page below the left
  // page's offset — so a strip in only one of them puts everything under the
  // edited block a strip's height apart between the copies: with the edit on
  // the left page, each right page then starts that far past where the left
  // page ended, and a heading or a few lines vanish into the seam (or repeat
  // across it, with the edit on the right). So a blank of the strip's exact
  // height stands after the block's twin in the other copy — the comment
  // card's placeholder idiom — resized as the note grows and re-seated when
  // the strip moves (a handover, a re-seat). Pinned, the strip is out of
  // flow and the blank leaves too.
  function syncEditingStripSpacer(session) {
    if (!session) return;
    const strip = session.strip;
    const inFlow = !!(strip && strip.isConnected && !strip.classList.contains('pinned'));
    const block = inFlow ? strip.previousElementSibling : null;
    const twin = block ? getCounterpartAnchorElement(block) : null;
    if (!twin) {
      if (session.stripSpacer) { try { session.stripSpacer.remove(); } catch {} }
      return;
    }
    let spacer = session.stripSpacer;
    if (!spacer) {
      spacer = document.createElement('div');
      spacer.className = 'md-editing-strip-spacer';
      session.stripSpacer = spacer;
    }
    if (spacer.previousElementSibling !== twin) twin.insertAdjacentElement('afterend', spacer);
    spacer.style.height = `${strip.offsetHeight || 0}px`;
  }

  function removeEditingStrip(session) {
    if (!session) return;
    if (session.strip) { try { session.strip.remove(); } catch {} }
    if (session.stripSpacer) { try { session.stripSpacer.remove(); } catch {} }
  }

  function seatEditingStrip() {
    const session = state.editing;
    if (!session || !session.strip || !session.strip.isConnected) return;
    const strip = session.strip;
    if (fullViewState()) {
      // Docked by the full-screen view's own rules, from its seat in the flow.
      if (strip.classList.contains('pinned') || strip.previousElementSibling !== session.el) {
        strip.classList.remove('pinned', 'pinned-top');
        session.el.insertAdjacentElement('afterend', strip);
      }
      return;
    }
    if (strip.contains(document.activeElement)) return;
    const pane = paneOf(session.el);
    const vp = viewportRectOf(pane);
    if (!vp) return;
    const pinAwayFromCaret = () => {
      const sel = window.getSelection && window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const r = sel.getRangeAt(0);
      if (!session.el.contains(r.startContainer)) return;
      const off = getTextOffsetWithin(session.el, r.startContainer, r.startOffset);
      const caretRect = rectForTextOffset(session.el, off);
      if (!caretRect) return;
      const caretLow = (caretRect.top + caretRect.bottom) / 2 > (vp.top + vp.bottom) / 2;
      strip.classList.toggle('pinned-top', caretLow);
    };
    const blockRect = session.el.getBoundingClientRect();
    const stripH = strip.offsetHeight || 0;
    const seatFits = blockRect.bottom >= vp.top && blockRect.bottom + stripH <= vp.bottom + 1;
    if (strip.classList.contains('pinned')) {
      if (seatFits) {
        strip.classList.remove('pinned', 'pinned-top');
        session.el.insertAdjacentElement('afterend', strip);
      } else {
        if (strip.parentElement !== pane) pane.appendChild(strip); // follow the caret's pane
        pinAwayFromCaret();
      }
      return;
    }
    const ownVp = viewportRectOf(paneOf(strip));
    const rect = strip.getBoundingClientRect();
    const seated = ownVp && rect.height > 0 && rect.top >= ownVp.top - 1 && rect.bottom <= ownVp.bottom + 1;
    if (seated) return;
    if (seatFits) {
      session.el.insertAdjacentElement('afterend', strip);
    } else {
      strip.classList.add('pinned');
      pane.appendChild(strip);
      pinAwayFromCaret();
    }
  }

  // What a spread rebuild would wipe if it ran now: an armed block's caret, an
  // open composer, an editing session, queued marks — all of them live in the
  // DOM layoutSpread replaces. Named rather than inlined because callers have
  // to ask it too: whoever mutates state and then asks for a render must know
  // the render can be refused, or the two drift apart. Thread rows did exactly
  // that — the set grew, nothing redrew, and the expansion surfaced later on an
  // unrelated render.
  function spreadLayoutFrozen() {
    return !!state.activeTarget
      || !!state.activeCard
      || !!state.editing
      || !!state.threadReply
      || state.queuedComments.length > 0;
  }

  function layoutSpread() {
    if (!state.article || !state.secondaryArticle || !state.doc || spreadLayoutFrozen()) return;
    state.threadRenderPending = false; // this render draws the thread layer too
    // Shift-aware: the rebuild swaps thread cards/marks in and out of the flow,
    // so hold the page top to content across it. Search refresh runs after —
    // when it jumps to a hit, that jump owns the frame and must land last.
    preserveSpreadTopAcross(() => {
      fitPages({ keep: false });
      const landings = landingsShown();
      const html = state.doc.html || '<div class="md-viewer-loading">Empty markdown file</div>';
      state.article.innerHTML = html;
      state.secondaryArticle.innerHTML = html;
      state.drawnDoc = state.doc;
      adoptTableFocusAnchor(); // a refresh's new id, with the blocks that carry it
      for (const landing of landings) {
        for (const target of landingElements(landing)) target.classList.add('md-landing-target');
      }
      reapplyLandingPulse();
      renderThreadLayer(false);
      renderPendingDiffBlocks();
      reserveArticleImages();
      updateBottomSpacer();
    });
    const didRefreshSearch = refreshSearchAfterRender();
    updateChangeHighlights();
    applyChangePulse();
    updateSelectionHighlights();
    if (!didRefreshSearch) syncSecondaryPane();
  }

  function clearLandingTarget() {
    if (!state.spreadLayout) return;
    for (const el of state.spreadLayout.querySelectorAll('.md-landing-target')) {
      el.classList.remove('md-landing-target');
    }
    clearLandingPulse();
  }

  function landingPulseVariant(kind) {
    if (kind === 'exact') return 'md-landing-pulse--exact';
    if (kind === 'anchor') return 'md-landing-pulse--anchor';
    return 'md-landing-pulse--neutral';
  }

  // Transient arrival flash on the landed block. Tracked apart from applyChangePulse
  // so a live refresh and a jump can't clear each other. Recorded by anchor id,
  // not element, because open() polls the thread store right after landAt and
  // that layoutSpread rebuilds the article's innerHTML — on an element record
  // the flash died at birth on any doc with a store. The rebuild re-applies the
  // classes to the fresh elements, restarting the animation; those rebuilds land
  // within the flash's first beat, so a restart reads as the flash itself.
  // animationend retires the record, so a later rebuild can't resurrect a
  // finished flash; the md-landing-target marker stays behind as the residue.
  function applyLandingPulse(landedEls, kind, landing) {
    clearLandingPulse();
    if (!landedEls || !landedEls.length) return;
    const variant = landingPulseVariant(kind);
    const landings = (Array.isArray(landing) ? landing : [landing]).filter((one) => one && one.id);
    state.landingPulse = landings.length ? { landings, variant } : null;
    // Force a reflow so re-adding the class restarts the animation on a repeat jump.
    if (state.article) void state.article.offsetWidth;
    for (const el of landedEls) startLandingPulseOn(el, variant);
  }

  // A table is one block, but a line of it is one of its rows: a jump into a
  // table lands on the row, which is what is marked and what the page turns
  // to, where the whole of a long table says nothing of where. The row for a
  // line of the table (its header and its rule are row 0; a line past either
  // end is the row at that end), or without a line the row whose source line
  // or cells hold the quoted text. Null when the jump names no row.
  function landingRowOf(table, line, text) {
    if (!table || table.tagName !== 'TABLE') return null;
    const rows = Array.from(table.querySelectorAll('tr'));
    const start = Number(table.getAttribute('data-source-start-line'));
    const end = Number(table.getAttribute('data-source-end-line'));
    if (!rows.length || !Number.isFinite(start) || !Number.isFinite(end)) return null;
    let at = Number.isFinite(line) ? Math.min(end, Math.max(start, line)) : NaN;
    if (!Number.isFinite(at) && text && state.sourceText) {
      const lines = state.sourceText.split(/\r?\n/).slice(start - 1, end);
      // A terminal preview may end in dots where it clipped the row.
      const clipped = text.replace(/\s*(?:\.{3}|…)$/, '');
      let found = lines.findIndex((source) => source.includes(text));
      if (found < 0 && clipped !== text) found = lines.findIndex((source) => source.trimStart().startsWith(clipped));
      if (found >= 0) at = start + found;
    }
    if (Number.isFinite(at)) return Math.min(rows.length - 1, Math.max(0, at - start - 1));
    const needle = String(text || '').replace(/\s+/g, ' ');
    const row = needle ? rows.findIndex((tr) => getRenderedText(tr).replace(/\s+/g, ' ').includes(needle)) : -1;
    return row < 0 ? null : row;
  }

  // What a landing marks: the block's copies, or the cells of the row landed
  // on in each copy of a table.
  function landingElements({ id, row }) {
    const blocks = getAnchorElementsById(id);
    if (row == null) return blocks;
    return blocks.flatMap((table) => {
      const tr = table.querySelectorAll('tr')[row];
      return tr ? Array.from(tr.children) : [table];
    });
  }

  // The landings on show, each as its block's id and, in a table, its row.
  function landingsShown() {
    const landings = new Map();
    for (const el of state.spreadLayout.querySelectorAll('.md-landing-target')) {
      const block = el.closest('[data-md-anchor-id]');
      const id = block && block.getAttribute('data-md-anchor-id');
      if (!id) continue;
      const row = block === el ? null : Array.from(block.querySelectorAll('tr')).indexOf(el.parentElement);
      if (row == null || row >= 0) landings.set(`${id}#${row}`, { id, row });
    }
    return Array.from(landings.values());
  }

  function startLandingPulseOn(el, variant) {
    el.classList.add('md-landing-pulse', variant);
    el.addEventListener('animationend', retireLandingPulse, { once: true });
  }

  function reapplyLandingPulse() {
    if (!state.landingPulse) return;
    const { landings, variant } = state.landingPulse;
    for (const landing of landings) {
      for (const el of landingElements(landing)) startLandingPulseOn(el, variant);
    }
  }

  function retireLandingPulse(event) {
    // animationend bubbles; only the pulse's own keyframes end the record
    // (a block's, or a cell's), and on the landed element, not a cell in it.
    if (event && event.animationName && !['md-change-pulse-kf', 'md-cell-change-pulse-kf'].includes(event.animationName)) return;
    if (event && event.target && event.currentTarget && event.target !== event.currentTarget) return;
    state.landingPulse = null;
  }

  function clearLandingPulse() {
    if (state.spreadLayout) {
      for (const el of state.spreadLayout.querySelectorAll('.md-landing-pulse')) {
        el.classList.remove('md-landing-pulse', 'md-landing-pulse--exact', 'md-landing-pulse--anchor', 'md-landing-pulse--neutral');
      }
    }
    state.landingPulse = null;
  }

  function clearActiveTarget() {
    unwashTarget(state.activeTarget);
    state.activeTarget = null;
    state.activeTargetPane = null;
    state.activeSelection = null;
    if (state.activeImage) {
      state.activeImage.classList.remove('md-copy-image');
      state.activeImage = null;
      state.copyBtn.reset();
    }
    state.activeLink = null;
    hideHint();
    syncBarActions();
    updateSelectionHighlights();
  }

  // The browser's selection goes with the armed one: left behind, unseen
  // (the page paints its own), the next click on it armed it again.
  function letGoOfSelection() {
    const selection = window.getSelection && window.getSelection();
    if (selection && selection.removeAllRanges) selection.removeAllRanges();
    clearActiveTarget();
  }

  function hideHint() {
    if (!state.hint) return;
    state.hint.classList.remove('on');
    state.hint.textContent = '';
    state.hint = null;
  }

  function closeActiveCard({ restoreQueuedDraft = false } = {}) {
    if (!state.activeCard) return;
    const { card, target, placeholder } = state.activeCard;
    const active = state.activeCard;
    state.activeCard = null;
    if (restoreQueuedDraft) restoreQueuedMarkdownCommentDraft(active);
    unwashTarget(target);
    // The bubble may sit above the page top (flipped away while composing);
    // removing it then shifts everything below — hold the page to content.
    preserveSpreadTopAcross(() => {
      try { card.remove(); } catch {}
      try { if (placeholder) placeholder.remove(); } catch {}
    });
    updateSelectionHighlights();
    syncSecondaryPane();
  }

  // ——— Drafts in the store (thread-drafts.js) ———
  // What is typed here and clicked away from is a draft in the document's
  // store, as a review's is: a thread with nothing sent, or a reply's unsent
  // words at a sent thread's end. threads.py leaves drafts out, so the agent
  // never sees them; a Send stamps them (main.js md-add-threads). The page
  // keeps its own records of them to draw and edit (queued comments, edit
  // overlays, reply drafts), each tied to its thread, and writes them
  // whenever they change, so they are there again however the document is
  // left (another view, ✕, a closed window) and draw again when it opens
  // (restoreDrafts).
  //
  // Writes go one at a time, in order. Each takes the records as they were
  // when it was asked for, reading a record's thread id only when it runs, so
  // a record a write is still adding is never added twice. A later ask for
  // the same document, not yet begun, takes an earlier one's place.
  let draftChain = Promise.resolve();
  const draftAsks = new Map(); // draft context → its latest snapshot not yet written
  let draftWriting = false;
  let draftWrites = 0; // writes begun, so a read can tell one crossed it

  function commentDraftPayload(record) {
    return withUnseen(getMarkdownThreadPayload(record),
      unseenRepliesOn({ anchorId: record.anchorId, cell: record.cell }, record.startedAt));
  }

  function editDraftPayload(ov) {
    const payload = buildEditThreadPayload(ov, state.doc, state.sourceText);
    return payload && withUnseen(payload, unseenRepliesOn({ anchorId: ov.anchorId, cell: ov.cell }, ov.startedAt));
  }

  // A draft drawn nowhere goes as it stands.
  function unplacedDraftPayload(thread) {
    const [first, second] = thread.messages || [];
    return { body: (first && first.body) || '', note: (second && second.body) || '', anchor: thread.anchor || {}, keep: true };
  }

  // The records as they stand: a comment reopened in its composer is still
  // the draft it was until the composer rests or discards it.
  function draftSnapshot() {
    const ctx = state.draftCtx;
    if (!ctx || !state.doc) return null;
    const drafts = [];
    const comments = state.queuedComments.slice();
    const reopened = state.activeCard && state.activeCard.originalQueuedComment;
    if (reopened && !comments.includes(reopened)) comments.push(reopened);
    for (const record of comments) drafts.push({ ref: record, ...commentDraftPayload(record) });
    for (const [, ov] of pendingEditEntries()) {
      const payload = editDraftPayload(ov);
      if (payload) drafts.push({ ref: ov, ...payload });
    }
    for (const thread of state.unplacedDrafts) drafts.push({ ref: thread, threadId: thread.id, ...unplacedDraftPayload(thread) });
    const replies = restingReplyDrafts({ except: null }).map((f) => withUnseen(f, replyUnseen(f.threadId)));
    return { ctx, drafts, replies };
  }

  function syncDrafts() {
    if (typeof syncMarkdownDrafts !== 'function') return draftChain;
    const snap = draftSnapshot();
    if (!snap) return draftChain;
    const waiting = draftAsks.has(snap.ctx);
    draftAsks.set(snap.ctx, snap);
    if (waiting) return draftChain;
    draftChain = draftChain.then(() => {
      const ask = draftAsks.get(snap.ctx);
      draftAsks.delete(snap.ctx);
      return ask ? writeDrafts(ask) : null;
    }).catch(() => {});
    return draftChain;
  }

  async function writeDrafts(ask) {
    draftWriting = true;
    draftWrites += 1;
    let result; // null when there was nothing to write
    try {
      result = await writeDraftsNow(ask);
    } catch (error) {
      result = { success: false, error: error && error.message };
    } finally {
      draftWriting = false;
    }
    if (!result || result.success) {
      ask.ctx.failed = false;
      if (result && ask.ctx === state.draftCtx) reconcileDrafts(result.data);
    } else {
      // Said once, until a write goes through again; each poll writes again.
      if (!ask.ctx.failed && typeof showToast === 'function') {
        showToast(`Could not keep your unsent words: ${result.error || 'the store could not be written'}`);
      }
      ask.ctx.failed = true;
    }
  }

  async function writeDraftsNow({ ctx, drafts, replies }) {
    const list = drafts.map((d, i) => ({
      key: `d${i}`,
      threadId: d.ref.threadId || d.threadId || '',
      keep: !!d.keep,
      body: d.body,
      note: d.note,
      anchor: d.anchor,
      unseen: d.unseen,
    }));
    const listed = new Set(list.map((d) => d.threadId).filter(Boolean));
    const replyIds = new Set(replies.map((r) => r.threadId));
    const drop = Array.from(ctx.ids).filter((id) => !listed.has(id));
    const dropReplies = Array.from(ctx.replyIds).filter((id) => !replyIds.has(id));
    if (!list.length && !replies.length && !drop.length && !dropReplies.length) return null;
    const result = await syncMarkdownDrafts({ docPath: ctx.doc, drafts: list, replies, drop, dropReplies });
    if (!result || !result.success) return result || { success: false };
    bindDraftIds(ctx, drafts, result.ids, 'd');
    ctx.replyIds = replyIds;
    return result;
  }

  // ——— The store is the truth for what rests ———
  // A review's page draws its drafts from the store each write returns. This
  // page draws its own records, so whenever it is at rest (nothing open, no
  // write on its way) it compares them with the store's drafts, after each
  // write and each poll, and draws them again from the store when the two
  // differ: another window's drafts on the document, a draft taken back
  // there, a record tied to the wrong thread. Words the store does not hold
  // yet (a write that failed) are written again, never dropped.
  function draftsAtRest() {
    return !!state.draftCtx && !draftWriting && !draftAsks.size && !state.activeCard && !state.editing
      && !state.threadReply && !state.activeTarget && !fullscreenViewer.isOpen();
  }

  // Drafts by thread id, with what they say: comparable from both sides.
  function draftIndexOfPage() {
    const drafts = [];
    let unbound = false;
    for (const record of state.queuedComments) {
      if (!record.threadId) unbound = true;
      drafts.push([record.threadId, String(record.comment || '').trim()]);
    }
    for (const ov of state.blockOverlays.values()) {
      if (!ov.threadId) unbound = true;
      drafts.push([ov.threadId, '']);
    }
    // Read as the store's are: the page holds them as the store gave them.
    for (const thread of state.unplacedDrafts) drafts.push(storedDraftIndexRow(thread));
    const replies = restingReplyDrafts({ except: null }).map((f) => [f.threadId, f.body]);
    return { unbound, sig: draftIndexSig(drafts, replies) };
  }

  function draftIndexOfStore(stored) {
    const { threads, replies } = draftsOf(stored);
    return draftIndexSig(threads.map(storedDraftIndexRow), Array.from(replies, ([id, r]) => [id, r.body]));
  }

  // A comment by its words, an edit by its thread alone: the page's overlay
  // and the store's envelope say the same edit in two forms.
  function storedDraftIndexRow(thread) {
    const body = String((thread.messages[0] && thread.messages[0].body) || '').trim();
    return [thread.id, parseEditEnvelope(body) ? '' : body];
  }

  function draftIndexSig(drafts, replies) {
    const sorted = (rows) => rows.slice().sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return JSON.stringify([sorted(drafts), sorted(replies)]);
  }

  function reconcileDrafts(stored) {
    const ctx = state.draftCtx;
    if (!stored || !draftsAtRest()) return;
    // After a failed write the page's words are the newer ones, new or
    // reworded, a comment's or a reply's: written again, never drawn over.
    if (ctx.failed) {
      syncDrafts();
      return;
    }
    const page = draftIndexOfPage();
    if (page.unbound) return; // one the store does not hold yet waits
    const sig = draftIndexOfStore(stored);
    // Once for a store that reads one way: a draft the page draws in its own
    // words (a selection quoted anew) must not redraw at every poll.
    if (sig === page.sig || ctx.redrawnFor === sig) return;
    ctx.redrawnFor = sig;
    redrawDraftsFromStore(stored);
  }

  function redrawDraftsFromStore(stored) {
    const ctx = state.draftCtx;
    clearQueuedMarkdownComments();
    state.blockOverlays = new Map();
    state.unplacedDrafts = [];
    state.replyDrafts = new Map();
    ctx.ids = new Set();
    ctx.replyIds = new Set();
    relayoutThroughQueuedComments(); // the document bare, for the drafts to be found on
    restoreDrafts(stored);
    reapplyEditDecorations();
    syncWaiting();
  }

  // The thread each record now is (main returns them by `<prefix><index>`),
  // and the set of drafts the page holds.
  function bindDraftIds(ctx, drafts, ids, prefix) {
    const held = new Set();
    drafts.forEach((d, i) => {
      const id = ids && ids[`${prefix}${i}`];
      if (!id) return;
      if (!d.keep) d.ref.threadId = id;
      held.add(id);
    });
    ctx.ids = held;
  }

  // Before the page lets go of its document: what is open rests, as a change
  // of view rests it, and the drafts are written as they stand.
  function leaveDrafts() {
    if (!state.doc || !state.draftCtx) return;
    settleForViewChange();
    syncDrafts();
    state.draftCtx = null;
    state.unplacedDrafts = [];
  }

  // The document's drafts, drawn as the page drew them before: a comment as
  // its queued mark, on the words it quotes; an edit as its marks, on a block
  // that still reads as the edit's old words; a reply as the draft in its
  // card. A draft whose text the document no longer holds is drawn under the
  // block that took its place, or at the document's end, to send as it
  // stands or discard (unplacedDrafts, rewriteSeatOf).
  function restoreDrafts(store) {
    const ctx = state.draftCtx;
    if (!ctx) return;
    const { threads, replies } = draftsOf(store);
    for (const thread of threads) {
      ctx.ids.add(thread.id);
      const first = thread.messages[0];
      if (parseEditEnvelope(first && first.body)) {
        const ov = draftEditOverlay(thread);
        const key = ov && editKey(ov.anchorId, ov.cell);
        if (ov && !state.blockOverlays.has(key)) {
          state.blockOverlays.set(key, ov);
          continue;
        }
      } else {
        const record = draftCommentRecord(thread);
        if (record) {
          state.queuedComments.push(record);
          continue;
        }
      }
      state.unplacedDrafts.push(thread);
    }
    for (const [id, reply] of replies) {
      state.replyDrafts.set(id, reply.body);
      if (Number.isFinite(reply.ts)) state.replyStartedAt.set(id, reply.ts);
      ctx.replyIds.add(id);
    }
  }

  // A draft comment's record, on the block it quotes, at the words it
  // quotes; null when the document no longer holds them there.
  function draftCommentRecord(thread) {
    const anchor = thread.anchor || {};
    const target = resolveThreadTarget(state.article, thread);
    if (!target) return null;
    if (!anchor.src) {
      const snip = snippetMatchText(anchor.snippet);
      if (!snip || !blockHoldsSnippet(target, snip)) return null; // its heading stands in: not its words
    }
    const anchorId = getAnchorIdForTarget(target);
    const first = thread.messages[0];
    const begun = { startedAt: Number.isFinite(first.ts) ? first.ts : Date.now() };
    let selection = null;
    if (!anchor.wholeBlock && !anchor.src) {
      const [range] = createThreadAnchorRanges(target, thread);
      if (!range) return null;
      const scope = tableAnchorScope(target, anchor);
      const cell = scope && /^T[DH]$/.test(scope.tagName) ? cellIndexOf(target, scope) : null;
      selection = {
        ...begun,
        targetKind: 'selection',
        anchorId,
        endAnchorId: anchorId,
        selectionStart: getTextOffsetWithin(target, range.startContainer, range.startOffset),
        selectionEnd: getTextOffsetWithin(target, range.endContainer, range.endOffset),
        selectedText: range.toString(),
        pane: 'left',
        cell,
      };
    }
    const armed = state.activeSelection;
    state.activeSelection = null; // a block comment takes no selection but its own
    try {
      const record = buildMarkdownCommentRecord(target, String(first.body || ''), selection || begun);
      record.threadId = thread.id;
      noteQueuedSelectionSource(record);
      return record;
    } finally {
      state.activeSelection = armed;
    }
  }

  // A draft edit's overlay: its marks put back into its block as the
  // document renders it, or into its cell; null when the block does not read
  // as the edit's old words.
  function draftEditOverlay(thread) {
    const [first, second] = thread.messages;
    const parsed = parseEditEnvelope(first.body);
    if (!parsed || parsed.kind !== 'merged' || parsed.lead) return null;
    const target = resolveThreadTarget(state.article, thread);
    const snip = snippetMatchText(thread.anchor && thread.anchor.snippet);
    if (!target || !snip || !blockHoldsSnippet(target, snip)) return null;
    const range = getBlockSourceRange(target);
    const el = range && renderBlockElement(blockSourceForRange(range));
    if (!el) return null;
    const scope = tableAnchorScope(target, thread.anchor);
    const cell = scope && /^T[DH]$/.test(scope.tagName) ? cellIndexOf(target, scope) : null;
    const seat = cell ? cellAt(el.tagName === 'TABLE' ? el : el.querySelector('table'), cell) : el;
    if (!seat || !decorateMergedIntoBlock(seat, parsed.segments, 'pending')) return null;
    const html = serializeMarkedBlock(seat);
    if (!/<del|<ins/.test(html)) return null;
    return {
      anchorId: getAnchorIdForTarget(target),
      cell,
      html,
      note: second && (second.author || 'user') === 'user' ? String(second.body || '') : '',
      startedAt: Number.isFinite(first.ts) ? first.ts : Date.now(),
      threadId: thread.id,
    };
  }

  // A draft drawn nowhere: at the document's end, in both pages, with what
  // it says and Discard. Send all sends it as it stands.
  // Where a thread whose words are gone is drawn: under the block that took
  // their place. A draft has such words only in a document opened again,
  // which has no earlier copy of the file to tell which block that is, as a
  // refresh does (findReplacementAnchor); while the document stays open, an
  // edit holds the agent's change instead. A sent thread has them from the
  // agent's write that rewrote its block until the agent repoints it, and
  // the page need not have read the file before that write. So the thread's
  // own words say it: the block that holds most of them, each word weighed
  // by how few blocks have it, so the words every paragraph shares say
  // little and a word now in no block counts as a rare one that was not
  // kept. In the thread's section while the section is there, the shortest
  // of equals. A block holding less than half the weight, or fewer than two
  // of the words, takes nothing. Worked out once for each anchor on each
  // document the page shows (not the newer one a held render waits with):
  // the store is read again on every change, its threads with it.
  const rewriteSeats = new WeakMap(); // drawn doc → Map(anchor's words → block id, or null)
  function rewriteSeatOf(thread) {
    const drawn = state.drawnDoc;
    if (!drawn || !state.article) return null;
    let seats = rewriteSeats.get(drawn);
    if (!seats) rewriteSeats.set(drawn, (seats = new Map()));
    const anchor = thread.anchor || {};
    const key = JSON.stringify([anchor.heading || '', anchor.context || anchor.snippet || '']);
    if (!seats.has(key)) seats.set(key, findRewriteOf(thread));
    return seats.get(key);
  }

  const PLAIN_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from', 'has',
    'have', 'in', 'is', 'it', 'its', 'not', 'of', 'on', 'or', 'so', 'that', 'the', 'this', 'to', 'was', 'were',
    'will', 'with']);
  function contentWords(text) {
    return (normalizeChangeMatchText(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
      .filter((word) => !PLAIN_WORDS.has(word));
  }

  function findRewriteOf(thread) {
    const anchor = thread.anchor || {};
    // A quote's block says more than the quote: a short one's anchor carries
    // its block as the context, and a cell's its row.
    const words = contentWords(anchor.context || anchor.snippet);
    if (words.length < 2) return null;
    const heading = normalizeChangeMatchText(anchor.heading);
    const blocks = [];
    const spread = new Map(); // word → how many blocks have it
    let headingEl = null;
    for (const el of state.article.querySelectorAll('[data-md-anchor-id]')) {
      if (el.matches('h1,h2,h3,h4,h5,h6')) { headingEl = el; continue; }
      const reading = el.querySelector('ins.md-pending-ins, ins.md-sent-ins') ? blockSourceReading(el) : getRenderedText(el);
      const own = contentWords(reading);
      const counts = new Map();
      for (const word of own) counts.set(word, (counts.get(word) || 0) + 1);
      for (const word of counts.keys()) spread.set(word, (spread.get(word) || 0) + 1);
      blocks.push({ el, counts, size: own.length, inSection: !!heading && headingReadsAs(headingEl, heading) });
    }
    const weight = (word) => Math.log((blocks.length + 2) / (Math.max(spread.get(word) || 0, 1) + 1));
    const total = words.reduce((sum, word) => sum + weight(word), 0);
    if (!total) return null;
    let best = null;
    for (const block of blocks) {
      const left = new Map(block.counts);
      let held = 0;
      let heldWeight = 0;
      for (const word of words) {
        if (!left.get(word)) continue;
        left.set(word, left.get(word) - 1);
        held += 1;
        heldWeight += weight(word);
      }
      if (held < 2 || heldWeight * 2 < total) continue;
      // In order: in its section, holding more of its weight, shorter.
      const score = [block.inSection ? 1 : 0, heldWeight / total, -block.size];
      const differs = best ? score.findIndex((v, k) => v !== best.score[k]) : -1;
      if (!best || (differs >= 0 && score[differs] > best.score[differs])) best = { el: block.el, score };
    }
    return best ? getAnchorIdForTarget(best.el) : null;
  }

  function buildUnplacedDraftRow(thread) {
    const row = document.createElement('div');
    row.className = 'md-draft-unplaced';
    row.dataset.mdKeepKey = `draft:${thread.id}`;
    row.addEventListener('mousedown', (event) => event.stopPropagation());
    row.addEventListener('click', (event) => event.stopPropagation());
    const head = document.createElement('div');
    head.className = 'md-draft-unplaced-head';
    const said = document.createElement('span');
    said.textContent = 'Not sent. The text it was on has changed.';
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.textContent = 'Discard';
    discard.addEventListener('click', (event) => {
      event.stopPropagation();
      state.unplacedDrafts = state.unplacedDrafts.filter((t) => t !== thread);
      syncDrafts();
      // Off both pages now: an edit resting on the page holds the layer's
      // render until Send (renderHeld).
      for (const article of [state.article, state.secondaryArticle]) {
        for (const el of (article ? article.querySelectorAll('.md-draft-unplaced') : [])) {
          if (el.dataset.mdKeepKey === row.dataset.mdKeepKey) el.remove();
        }
      }
      scheduleThreadLayerRender();
      syncWaiting();
    });
    head.append(said, discard);
    row.append(head);
    const first = thread.messages[0];
    if (parseEditEnvelope(first.body)) {
      row.append(buildSentDiffElement(thread));
    } else {
      // What it was said about, as the text read then.
      const quoted = String((thread.anchor && thread.anchor.snippet) || '').trim();
      if (quoted) {
        const quote = document.createElement('div');
        quote.className = 'md-draft-unplaced-quote';
        quote.textContent = `“${quoted}”`;
        row.append(quote);
      }
      const text = document.createElement('div');
      text.className = 'md-anno-text';
      text.textContent = String(first.body || '');
      row.append(text);
    }
    return row;
  }

  // The viewer's own teardown — runs from band.onClose (✕, or md.close()).
  function teardownMarkdown() {
    state.openToken += 1;
    reservedArticleImages.clear();
    stopMarkdownAutoRefresh();
    leaveDrafts();
    if (state.search.isOpen && typeof closeSearchBar === 'function') {
      closeSearchBar();
    } else {
      closeSearch();
    }
    closeActiveCard();
    clearQueuedMarkdownComments();
    clearActiveTarget();
    clearLandingTarget();
    clearSelectionHighlights();
    clearMarkdownChangeHighlightState();
    closeThreadReply({ render: false });
    state.replyDrafts.clear();
    state.replyStartedAt.clear();
    state.threadStore = null;
    state.threadStoreSig = '';
    state.agentMarks = null;
    state.agentLandTargets = [];
    state.unseenTargets.clear();
    unseen.reset();
    state.threadRenderPending = false;
    state.resolvedExpanded = new Map();
    state.foldedFresh = new Set();
    state.openQuotes = new Set();
    state.cellGaps = new Set();
    state.editing = null;
    state.blockOverlays = new Map();
  }

  function close() {
    band.close(); // fires band.onClose → teardownMarkdown + the host onClose
  }

  function showLoading(filePath) {
    ensureMounted();
    band.open();
    setTitle(filePath || 'Markdown');
    state.article.innerHTML = '<div class="md-viewer-loading">Loading markdown...</div>';
    if (state.secondaryArticle) state.secondaryArticle.innerHTML = '';
    state.drawnDoc = null;
  }

  function showError(message) {
    ensureMounted();
    state.article.innerHTML = '';
    if (state.secondaryArticle) state.secondaryArticle.innerHTML = '';
    state.drawnDoc = null;
    const error = document.createElement('div');
    error.className = 'md-viewer-error';
    error.textContent = message || 'Could not load markdown';
    state.article.appendChild(error);
  }

  function getAnchorElement(anchor) {
    if (!anchor || !state.article) return null;
    return state.article.querySelector(`[data-md-anchor-id="${escapeSelectorValue(anchor.id)}"]`);
  }

  function isInSecondaryPane(element) {
    return !!(element && state.secondaryPane && state.secondaryPane.contains(element));
  }

  function getCounterpartAnchorElement(target) {
    if (!target || !target.getAttribute) return null;
    const id = target.getAttribute('data-md-anchor-id');
    if (!id) return null;
    const candidates = getAnchorElementsById(id);
    return candidates.find((candidate) => candidate !== target && (
      isInSecondaryPane(candidate) !== isInSecondaryPane(target)
    )) || null;
  }

  function getAnchorIdForTarget(target) {
    return target && target.getAttribute ? target.getAttribute('data-md-anchor-id') : '';
  }

  function insertCommentFlowElementAfterTarget(target, element) {
    if (!target || !element) return;
    const anchorId = getAnchorIdForTarget(target);
    if (anchorId) element.setAttribute('data-md-comment-anchor-id', anchorId);

    let reference = target;
    while (
      reference.nextElementSibling
      && anchorId
      && reference.nextElementSibling.getAttribute('data-md-comment-anchor-id') === anchorId
    ) {
      reference = reference.nextElementSibling;
    }
    reference.insertAdjacentElement('afterend', element);
  }

  function createFlowPlaceholderForTarget(target, className) {
    const counterpart = getCounterpartAnchorElement(target);
    if (!counterpart) return null;
    const placeholder = document.createElement('div');
    placeholder.className = className;
    insertCommentFlowElementAfterTarget(counterpart, placeholder);
    return placeholder;
  }

  function createCommentPlaceholderForTarget(target) {
    return createFlowPlaceholderForTarget(target, 'md-comment-card-spacer');
  }

  function syncActiveCommentPlaceholder() {
    if (!state.activeCard || !state.activeCard.placeholder) return;
    state.activeCard.placeholder.style.height = `${state.activeCard.card.offsetHeight}px`;
  }

  function getTargetSourceStartLine(target) {
    const line = Number(target && target.getAttribute && target.getAttribute('data-source-start-line'));
    return Number.isFinite(line) ? line : Number.MAX_SAFE_INTEGER;
  }

  function getActiveMarkdownCommentText() {
    return state.activeCard && state.activeCard.textarea
      ? state.activeCard.textarea.value.trim()
      : '';
  }

  function buildMarkdownCommentRecord(target, comment, existing = null) {
    const selection = existing && (isMarkdownSelectionKind(existing.targetKind) || isMarkdownSelectionKind(existing.kind))
      ? existing
      : state.activeSelection;
    const selectionKind = selection && isMarkdownSelectionKind(selection.targetKind)
      ? selection.targetKind
      : (selection && isMarkdownSelectionKind(selection.kind) ? selection.kind : null);
    const isSelection = !!(selection && (selection.selectedText || selectionKind));
    const targetKind = isSelection ? (selectionKind || 'selection') : 'block';
    const anchorId = selection && selection.anchorId ? selection.anchorId : getAnchorIdForTarget(target);
    const endAnchorId = selection && selection.endAnchorId ? selection.endAnchorId : anchorId;
    const selectionStart = selection && Number.isFinite(selection.selectionStart) ? selection.selectionStart : 0;
    const selectionEnd = selection && Number.isFinite(selection.selectionEnd)
      ? selection.selectionEnd
      : (selection && selection.selectedText ? selectionStart + String(selection.selectedText).length : 0);
    return {
      id: existing && Number.isFinite(existing.id) ? existing.id : ++state.nextCommentId,
      // The draft thread it is in the store, once written (syncDrafts).
      threadId: (existing && existing.threadId) || null,
      // Authoring order — the id sequence already is it, no clock needed.
      createdAt: existing && Number.isFinite(existing.createdAt) ? existing.createdAt : state.nextCommentId,
      // When it was begun, on this window's clock (unseenRepliesOn).
      startedAt: existing && Number.isFinite(existing.startedAt) ? existing.startedAt : Date.now(),
      anchorId,
      endAnchorId,
      target,
      pane: selection && selection.pane ? selection.pane : (isInSecondaryPane(target) ? 'right' : 'left'),
      filePath: state.resolvedPath || state.filePath,
      sourceStartLine: getTargetSourceStartLine(target),
      selectionStart,
      selectionEnd,
      // A table's clicked cell (its row and column), and for any quote from
      // a table what tells the agent where it sits (tableContextFor).
      cell: isSelection && selection.cell ? selection.cell : null,
      tableContext: isSelection && endAnchorId === anchorId ? tableContextFor(target, selectionStart, selectionEnd) : null,
      sectionHierarchy: getSectionHierarchyForTarget(target),
      targetText: getRenderedText(target),
      imageAnchor: imageAnchorForTarget(target),
      targetKind,
      selectedText: isSelection ? String(selection.selectedText || '') : '',
      comment,
      card: null,
      placeholder: null,
    };
  }

  // An image-only block carries no anchorable text (its <img> renders no text
  // nodes), so a comment on it can't anchor by snippet. Return the image's
  // authored src (data-md-src) as the key, with alt as the label; null for any
  // block that has its own text — those anchor by text as usual.
  function imageAnchorForTarget(target) {
    if (!target || getRenderedText(target).trim()) return null;
    const img = target.matches && target.matches('img')
      ? target
      : (target.querySelector && target.querySelector('img[data-md-src]'));
    const src = img && img.getAttribute ? (img.getAttribute('data-md-src') || '') : '';
    return src ? { src, alt: img.getAttribute('alt') || '' } : null;
  }

  // Thread payload for the sidecar store (~/agent-threads/contract.md prose
  // anchor). Context disambiguates only a short sub-block selection; a whole
  // block or a long snippet stands alone. heading = the nearest heading, in
  // the author's own words, for locating a lost anchor. An image-only block has
  // no such text, so it anchors by the image itself (contract.md image anchor).
  // A quote from a table, a clicked cell or words selected in one row, takes
  // its row as context whatever its length, since a cell's text ("Yes", "0")
  // repeats down a table, and inside one cell its column's header too
  // (`column`), since it can repeat along a row. A block that reads like
  // others under its heading is told from them by `occurrence`
  // (withOccurrence).
  function getMarkdownThreadPayload(comment) {
    const selected = String(comment.selectedText || '');
    // Trimmed: an image run keeps whitespace between its images (an HTML-authored
    // triptych's &nbsp; spacers), which must not read as anchorable block text.
    const blockText = String(comment.targetText || '').trim();
    const hierarchy = Array.isArray(comment.sectionHierarchy) ? comment.sectionHierarchy : [];
    const heading = hierarchy.length ? String(hierarchy[hierarchy.length - 1]) : '';
    const image = !selected && !blockText ? comment.imageAnchor : null;
    const table = selected ? comment.tableContext : null;
    if (image) {
      return {
        body: comment.comment,
        anchor: { snippet: image.alt || '', src: image.src, context: '', wholeBlock: true, heading },
      };
    }
    return {
      body: comment.comment,
      anchor: withOccurrence({
        snippet: selected || blockText,
        context: table ? table.row : (selected && selected !== blockText && selected.length < 64 ? blockText : ''),
        wholeBlock: !selected,
        heading,
        ...(table && table.column ? { column: table.column } : {}),
      }, comment.anchorId),
    };
  }

  function getPendingMarkdownCommentRecords() {
    const activeComment = getActiveMarkdownCommentText();
    if (!state.activeCard || !activeComment) return [...state.queuedComments];

    const activeRecord = buildMarkdownCommentRecord(
      state.activeCard.target,
      activeComment,
      state.activeCard.originalQueuedComment || state.activeCard,
    );
    const comments = [...state.queuedComments];
    if (state.activeCard.queueMode) {
      const index = Number.isInteger(state.activeCard.queueIndex)
        ? Math.max(0, Math.min(state.activeCard.queueIndex, comments.length))
        : comments.length;
      comments.splice(index, 0, activeRecord);
      return comments;
    }
    comments.push(activeRecord);
    return comments;
  }

  function getPendingMarkdownCommentCount() {
    return state.queuedComments.length + (getActiveMarkdownCommentText() ? 1 : 0);
  }

  // Reply drafts resting in their cards (typed, then clicked away) on threads
  // still in the store. The reply being typed is not one of them: it rides as
  // the Send's own reply, so `except` defaults to its thread.
  function restingReplyDrafts({ except = state.threadReply ? state.threadReply.threadId : null } = {}) {
    const threads = (state.threadStore && Array.isArray(state.threadStore.threads)) ? state.threadStore.threads : [];
    return Array.from(state.replyDrafts.entries())
      .filter(([id, text]) => id !== except && String(text || '').trim() && threads.some((t) => t.id === id))
      .map(([threadId, text]) => ({ threadId, body: String(text).trim() }));
  }

  // What of the document's a Send flushes beyond the composer it is pressed in:
  // queued comments, edits, and resting reply drafts.
  function pendingBatchCount(options) {
    return state.queuedComments.length + state.blockOverlays.size + restingReplyDrafts(options).length
      + state.unplacedDrafts.length;
  }

  // Every Send is a Send all, so every Send label counts that, and the comments
  // waiting on the terminal, which go with it.
  function sendsWithIt(options) {
    return pendingBatchCount(options) + terminalState().comments;
  }

  function removeQueuedMarkdownCommentCard(comment) {
    // A mark taken away under the pointer gets no mouseleave.
    if (comment && state.liftedQueuedComment === comment) state.liftedQueuedComment = null;
    preserveSpreadTopAcross(() => {
      try { if (comment && comment.card) comment.card.remove(); } catch {}
      try { if (comment && comment.cardCounterpart) comment.cardCounterpart.remove(); } catch {}
      try { if (comment && comment.placeholder) comment.placeholder.remove(); } catch {}
    });
    if (comment) {
      comment.card = null;
      comment.cardCounterpart = null;
      comment.placeholder = null;
    }
  }

  // A queued comment rests as a small mark — same grammar as pending edits:
  // the composing card was the active state; once clicked away, your words
  // wait as a plain resting line (hover reads them back). Clicking reopens the composer,
  // where editing, sending, and discarding live.
  function buildQueuedMarkElement(comment) {
    const card = document.createElement('div');
    card.className = 'md-queued-comment-mark';
    const text = document.createElement('span');
    text.className = 'md-anno-text';
    // A comment shows its first line at rest (an edit shows its in-place diff
    // instead, so it needs no line). Same grammar as the collapsed thread row.
    text.textContent = String(comment.comment || '').split('\n')[0].replace(/\s+/g, ' ').trim();
    card.append(text);
    card.title = `${comment.comment} — click to edit`;
    card.addEventListener('mouseenter', () => liftQueuedWords(comment));
    card.addEventListener('mouseleave', () => liftQueuedWords(null));
    card.addEventListener('mousedown', (event) => event.stopPropagation());
    card.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openQueuedMarkdownCommentForEdit(comment, card);
    });
    card.addEventListener('dblclick', (event) => event.stopPropagation());
    syncHeldRefreshNote(card, !!comment.holdsRefresh);
    return card;
  }

  function createQueuedMarkdownCommentCard(comment) {
    // The block is rendered in BOTH page articles; which page shows it depends on
    // the (possibly off-grid) scroll fitActiveCommentCard left behind. Render the
    // mark in both articles so it follows the block across flips — otherwise a grid
    // realign that moves the block to the opposite pane orphans a single-pane mark,
    // and it vanishes while the comment stays queued. The two identical marks are
    // each other's height spacer, so the panes stay aligned with no separate spacer.
    comment.placeholder = null;
    preserveSpreadTopAcross(() => {
      comment.card = buildQueuedMarkElement(comment);
      insertCommentFlowElementAfterTarget(comment.target, comment.card);
      const counterpart = getCounterpartAnchorElement(comment.target);
      comment.cardCounterpart = counterpart ? buildQueuedMarkElement(comment) : null;
      if (comment.cardCounterpart) insertCommentFlowElementAfterTarget(counterpart, comment.cardCounterpart);
    });
    updateSelectionHighlights();
    syncSecondaryPane();
  }

  // A block's text has two readings once an edit rests in it: as drawn
  // (inserted words in, struck ones out: what every offset in this file
  // counts) and as its frozen source renders (the reverse). An edit made
  // after a comment was queued moves the first under the comment's words and
  // never the second. So a queued selection keeps its place in the second
  // (sourceStart, sourceEnd), and every render puts it back on the page from
  // there: its highlight, and where its composer reopens, stay on its words.
  function textReadings(root) {
    const parts = [];
    const filter = window.NodeFilter || { SHOW_TEXT: 4 };
    const walker = document.createTreeWalker(root, filter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      const tag = parent && parent.tagName ? parent.tagName.toUpperCase() : '';
      if (!node.nodeValue || !parent || tag === 'SCRIPT' || tag === 'STYLE') continue;
      parts.push({
        length: node.nodeValue.length,
        drawn: !parent.closest('del.md-pending-del, del.md-sent-del'),
        source: !parent.closest('ins.md-pending-ins, ins.md-sent-ins'),
      });
    }
    return parts;
  }

  // The span [start, end) of one reading, in the other; null when none of
  // its characters are in the other (words typed in by an edit since undone).
  function spanAcrossReadings(root, start, end, from, to) {
    if (!root || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const parts = textReadings(root);
    // Where the character at `index` of `from` falls in `to`, and whether it is there at all.
    const cross = (index) => {
      let a = 0;
      let b = 0;
      for (const part of parts) {
        if (part[from] && index < a + part.length) return { at: b + (part[to] ? index - a : 0), shared: part[to] };
        if (part[from]) a += part.length;
        if (part[to]) b += part.length;
      }
      return null;
    };
    const first = cross(start);
    const last = cross(end - 1);
    if (!first || !last) return null;
    const span = { start: first.at, end: last.at + (last.shared ? 1 : 0) };
    return span.end > span.start ? span : null;
  }

  function isOneBlockSelection(comment) {
    return isMarkdownSelectionKind(comment.targetKind)
      && (comment.endAnchorId || comment.anchorId) === comment.anchorId
      && Number.isFinite(comment.selectionStart) && Number.isFinite(comment.selectionEnd);
  }

  // Taken while the block is drawn as it was when the offsets were counted:
  // nothing renders between a selection and its comment's queueing.
  function noteQueuedSelectionSource(comment) {
    comment.sourceStart = null;
    comment.sourceEnd = null;
    if (!isOneBlockSelection(comment) || !comment.target || !comment.target.isConnected) return;
    const span = spanAcrossReadings(comment.target, comment.selectionStart, comment.selectionEnd, 'drawn', 'source');
    if (!span) return;
    comment.sourceStart = span.start;
    comment.sourceEnd = span.end;
  }

  function insertQueuedMarkdownComment(comment, index) {
    const targetIndex = Number.isInteger(index)
      ? Math.max(0, Math.min(index, state.queuedComments.length))
      : state.queuedComments.length;
    noteQueuedSelectionSource(comment);
    state.queuedComments.splice(targetIndex, 0, comment);
    createQueuedMarkdownCommentCard(comment);
    syncWaiting();
  }

  function removeQueuedMarkdownComment(comment) {
    const at = state.queuedComments.indexOf(comment);
    if (at !== -1) state.queuedComments.splice(at, 1);
    removeQueuedMarkdownCommentCard(comment);
    updateSelectionHighlights();
    syncWaiting();
  }

  function clearQueuedMarkdownComments() {
    for (const comment of state.queuedComments) removeQueuedMarkdownCommentCard(comment);
    state.queuedComments.length = 0;
    updateSelectionHighlights();
    syncSecondaryPane();
  }

  function queueActiveMarkdownCommentDraft() {
    const comment = getActiveMarkdownCommentText();
    if (!state.activeCard || !comment) return false;
    const source = state.activeCard;
    const queued = buildMarkdownCommentRecord(
      source.target,
      comment,
      source.originalQueuedComment || source,
    );
    const queueIndex = Number.isInteger(source.queueIndex) ? source.queueIndex : undefined;
    closeActiveCard();
    insertQueuedMarkdownComment(queued, queueIndex);
    clearActiveTarget();
    syncDrafts();
    return true;
  }

  function restoreQueuedMarkdownCommentDraft(comment) {
    if (!comment || !comment.originalQueuedComment) return false;
    insertQueuedMarkdownComment(comment.originalQueuedComment, comment.queueIndex);
    return true;
  }

  // --- Editing core (docs/dev/maintainer/md-editing-design.md): a user edit is a comment. Marks
  // strike in place over the FROZEN rendered block; the file on disk is truth
  // and is never rewritten. The marked overlay (state.blockOverlays, keyed by
  // the block's stable anchorId, and in a table by the cell as well: editKey)
  // is the single source of truth for both the on-screen decoration and the
  // [Edit] envelope. The agent interprets at handoff. ---

  function getBlockSourceRange(target) {
    const start = Number(target && target.getAttribute('data-source-start-line'));
    const end = Number(target && target.getAttribute('data-source-end-line'));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) return null;
    return { start, end }; // 1-based, inclusive
  }

  function blockSourceForRange(range) {
    if (!range) return '';
    return state.sourceText.split('\n').slice(range.start - 1, range.end).join('\n');
  }

  // Render a single block's source to a detached element (its typeset form,
  // inline markup and all). Used to build a derived overlay when an edit
  // arrives with no live marks (a whole-text replacement).
  function renderBlockElement(blockSource) {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdownDocument(
      blockSource,
      markdownImageOptions({ path: state.resolvedPath || state.filePath }),
    ).html;
    if (host.children.length !== 1) return null;
    const el = host.firstElementChild;
    for (const n of [el, ...el.querySelectorAll('[data-md-anchor-id]')]) {
      n.removeAttribute('data-md-anchor-id');
      n.removeAttribute('data-source-start-line');
      n.removeAttribute('data-source-end-line');
    }
    return el;
  }

  // The plain-text flavor of a copy: message text from a slice of the FROZEN
  // SOURCE, for a chat box or a plain paste — so comments and un-sent edits,
  // which live in the sidecar store, never the source, are excluded for free.
  // Headings and rules are dropped; each paragraph collapses to a single line
  // (soft wraps gone); top-level list items get a blank line between them,
  // with nested items on their own lines (not repeated inside the parent's
  // line). Ordered items keep their literal numbers. Code blocks keep their
  // line breaks; blocks are separated by a blank line. Link destinations are
  // spelled out and each table row is a block of labeled cells.
  function buildMessageText(src) {
    if (!String(src || '').trim()) return '';
    const host = document.createElement('div');
    host.innerHTML = renderMarkdownDocument(
      String(src), markdownImageOptions({ path: state.resolvedPath || state.filePath }),
    ).html;
    const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const inlineText = (el) => {
      const flat = el.cloneNode(true);
      for (const br of flat.querySelectorAll('br')) br.replaceWith(document.createTextNode(' '));
      for (const link of flat.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href');
        const label = oneLine(link.textContent) || href;
        // Autolinks and email addresses already display their destination.
        const bareHref = href.replace(/^(?:https?:\/\/|mailto:|tel:)/i, '');
        link.replaceWith(document.createTextNode(
          label === href || label === bareHref ? label : `${label} (${href})`,
        ));
      }
      return oneLine(flat.textContent);
    };
    const ownText = (li) => {
      const clone = li.cloneNode(true);
      for (const nested of clone.querySelectorAll('ul, ol')) nested.remove();
      const text = inlineText(clone);
      const list = li.parentElement;
      if (!text || !list || list.tagName !== 'OL') return text;
      const index = Array.from(list.children).indexOf(li);
      return `${Number(list.getAttribute('start') || 1) + index}. ${text}`;
    };
    const tableText = (el) => {
      let headers = [];
      const records = [];
      for (const section of el.children) {
        for (const row of section.rows) {
          const cells = Array.from(row.cells).map(inlineText);
          if (section.tagName === 'THEAD') headers = cells;
          else records.push(cells.map((text, i) => `${headers[i] || `Column ${i + 1}`}: ${text}`).join('\n'));
        }
      }
      return records.length ? records.join('\n\n') : headers.join(' | ');
    };
    const parts = [];
    for (const el of Array.from(host.children)) {
      const tag = (el.tagName || '').toUpperCase();
      if (/^H[1-6]$/.test(tag) || tag === 'HR') continue;
      if (tag === 'UL' || tag === 'OL') {
        for (const li of el.children) {
          const items = [li, ...li.querySelectorAll('li')].map(ownText).filter(Boolean);
          if (items.length) parts.push(items.join('\n'));
        }
        continue;
      }
      const text = tag === 'PRE'
        ? String(el.textContent || '').replace(/\s+$/, '') // code: keep line breaks
        : tag === 'TABLE' ? tableText(el) : inlineText(el);
      if (text) parts.push(text);
    }
    return parts.join('\n\n');
  }

  // The rich flavor of a copy: the document's own structure — headings,
  // emphasis, real lists, code, tables, links — in bare semantic tags, for
  // Word, Outlook or any rich editor. Destinations sanitize a paste down to
  // tags and a few inline styles, so nothing here leans on the viewer's
  // stylesheet: every attribute goes, and the little styling that has no tag
  // (a code font, table borders, alignment) is written inline. Images stay
  // out (a local file path means nothing to the destination), and a link that
  // only resolves inside the viewer keeps its text. Mutates `root`.
  const RICH_COPY_TAGS = new Set([
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'BR', 'HR', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'PRE', 'CODE',
    'STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'SUB', 'SUP', 'A', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD',
  ]);
  const RICH_COPY_DROPPED = 'img, script, style, button, textarea, select, del.md-pending-del, del.md-sent-del, '
    + '.md-comment-card, .md-queued-comment-card, .md-pending-strip, .md-thread-card, .md-thread-waiting-line';
  const RICH_COPY_CODE_FONT = "font-family:Consolas,'Courier New',monospace";
  function richCopyHtml(root) {
    for (const box of root.querySelectorAll('input[type="checkbox"]')) {
      box.replaceWith(document.createTextNode(box.checked ? '☑ ' : '☐ '));
    }
    for (const el of root.querySelectorAll(`${RICH_COPY_DROPPED}, input`)) el.remove();
    for (const el of Array.from(root.querySelectorAll('*'))) {
      const tag = el.tagName;
      const href = tag === 'A' ? el.getAttribute('href') || '' : '';
      const inCodeBlock = tag === 'CODE' && el.parentElement && el.parentElement.tagName === 'PRE';
      if (!RICH_COPY_TAGS.has(tag) || inCodeBlock || (tag === 'A' && !/^(?:https?:|mailto:|tel:)/i.test(href))) {
        el.replaceWith(...el.childNodes);
        continue;
      }
      const styles = [];
      const align = el.style && el.style.textAlign;
      if (align) styles.push(`text-align:${align}`);
      else if (el.classList.contains('md-center')) styles.push('text-align:center');
      const start = tag === 'OL' ? el.getAttribute('start') : null;
      const spans = ['colspan', 'rowspan'].map((name) => [name, el.getAttribute(name)]);
      for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
      if (tag === 'A') el.setAttribute('href', href);
      if (start) el.setAttribute('start', start);
      if (tag === 'CODE') styles.push(RICH_COPY_CODE_FONT);
      if (tag === 'PRE') styles.push(RICH_COPY_CODE_FONT, 'white-space:pre-wrap');
      if (tag === 'TABLE') {
        el.setAttribute('border', '1');
        el.setAttribute('cellpadding', '6');
        styles.push('border-collapse:collapse');
      }
      if (tag === 'TH' || tag === 'TD') {
        for (const [name, value] of spans) if (value) el.setAttribute(name, value);
        styles.push('border:1px solid #888', 'padding:6px');
      }
      if (styles.length) el.setAttribute('style', styles.join(';'));
    }
    // A block that held only an image is now empty.
    for (const el of root.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote')) {
      if (!el.textContent.trim() && !el.querySelector('br, hr, table')) el.remove();
    }
    return root.innerHTML.trim();
  }

  function buildRichCopy(src) {
    if (!String(src || '').trim()) return '';
    const host = document.createElement('div');
    host.innerHTML = renderMarkdownDocument(String(src), null).html;
    return richCopyHtml(host);
  }

  // The rich flavor of a text selection, cut from the rendered article (a
  // selection is offsets into rendered text; the source has no such slice).
  // The cut keeps what the selection sat inside: the bold a phrase was in,
  // and, when it spans items or cells, the list (with its numbering) or the
  // table that holds them. It does not keep the block a phrase came out of,
  // so three words from a heading or a list item paste as three words. Empty
  // when the cut's text is not the selection's, which leaves the copy plain
  // rather than pasting something else.
  const RICH_COPY_INLINE_CONTEXT = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'SUB', 'SUP', 'A', 'CODE', 'PRE']);
  const RICH_COPY_CONTAINER_CONTEXT = new Set(['UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TR']);
  function buildRichSelectionCopy(record) {
    const article = state.article;
    const startEl = getArticleAnchorById(article, record.anchorId);
    const endEl = getArticleAnchorById(article, record.endAnchorId || record.anchorId);
    const start = getTextPositionWithin(startEl, record.selectionStart);
    const end = getTextPositionWithin(endEl, record.selectionEnd);
    if (!start || !end) return '';
    // The cut may begin partway down an ordered list; its numbers stay the list's.
    const startNumber = (list) => {
      const first = Array.from(list.children).findIndex((li) => li.contains(start.node));
      return first > 0 ? String(Number(list.getAttribute('start') || 1) + first) : null;
    };
    let content;
    let context;
    try {
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      content = range.cloneContents();
      context = range.commonAncestorContainer;
    } catch {
      return '';
    }
    // Everything before the start is cut away, so what leads down to it is
    // the first child at each level of the cut.
    const leading = [];
    for (let node = start.node; node && node !== context; node = node.parentNode) leading.unshift(node);
    let cut = content;
    for (const live of leading) {
      cut = cut.firstChild;
      if (!cut) break;
      const number = live.tagName === 'OL' && cut.tagName === 'OL' ? startNumber(live) : null;
      if (number) cut.setAttribute('start', number);
    }
    if (context.nodeType !== 1) context = context.parentElement;
    // A container wraps the cut only while the cut is whole items or cells
    // of it, which ends at the first block (an item, a cell) on the way up.
    let spansItems = true;
    for (let el = context; el && el !== article; el = el.parentElement) {
      if (RICH_COPY_CONTAINER_CONTEXT.has(el.tagName)) {
        if (!spansItems) continue;
      } else if (!RICH_COPY_INLINE_CONTEXT.has(el.tagName)) {
        spansItems = false;
        continue;
      }
      const wrapper = el.cloneNode(false);
      const number = el.tagName === 'OL' ? startNumber(el) : null;
      if (number) wrapper.setAttribute('start', number);
      wrapper.appendChild(content);
      content = wrapper;
    }
    const host = document.createElement('div');
    host.appendChild(content);
    const html = richCopyHtml(host);
    const bare = (s) => String(s || '').replace(/\s+/g, '');
    return bare(host.textContent) === bare(record.selectedText) ? html : '';
  }

  // What copy takes: the armed thing, or the whole document when nothing is
  // armed. A heading stands for its section — the body under it, up to the
  // next heading of its level or higher (a sub-section's body rides along;
  // the sub-heading itself drops like any heading); any other block is
  // itself; a selection record is its text (already text, so `raw`). `src` is
  // the source slice both the plain and the markdown variants read; `label`
  // is the noun the bar button shows.
  function copyScope() {
    // An armed cell still copies its table: the table is what goes elsewhere.
    const sel = state.activeSelection;
    if (sel && sel.selectedText && !sel.cell) return { label: 'selection', src: sel.selectedText, raw: true };
    const target = state.activeTarget;
    // The whole is named as the parts are, by how much it is: "document"
    // (it was "text" until 2026-12-10, which every scope's copy is).
    if (!target) return { label: 'document', src: state.sourceText || '' };
    const lines = String(state.sourceText || '').split('\n');
    const tag = (target.tagName || '').toUpperCase();
    if (/^H[1-6]$/.test(tag)) {
      const startLine = Number(target.getAttribute('data-source-start-line'));
      const headings = state.doc && Array.isArray(state.doc.headings) ? state.doc.headings : [];
      const i = headings.findIndex((h) => h.startLine === startLine);
      if (i === -1) return { label: 'section', src: '' };
      const next = headings.slice(i + 1).find((h) => h.level <= headings[i].level);
      const end = next ? next.startLine - 1 : lines.length;
      return { label: 'section', src: lines.slice(headings[i].endLine, end).join('\n') };
    }
    const label = {
      P: 'paragraph', UL: 'list', OL: 'list', LI: 'item', PRE: 'code', BLOCKQUOTE: 'quote', TABLE: 'table',
    }[tag] || 'block';
    const range = getBlockSourceRange(target);
    if (!range) return { label, src: '' };
    // A nested item's lines carry the parent's indentation; alone, that would
    // read as an indented code block. Lift the slice to column 0.
    const slice = lines.slice(range.start - 1, range.end);
    const indents = slice.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0].length);
    const indent = indents.length ? Math.min(...indents) : 0;
    return { label, src: slice.map((l) => l.slice(indent)).join('\n') };
  }

  function handleCopyModifier(event) {
    if (!band.isOpen()) return;
    const source = isFollowModifier(event);
    if (source === state.copySourceHint) return;
    state.copySourceHint = source;
    syncBarActions();
  }

  function resetCopyModifier() {
    if (!state.copySourceHint) return;
    state.copySourceHint = false;
    syncBarActions();
  }

  // Name both the scope and the modifier-click format before the click. The
  // visible label updates even if a native tooltip has already appeared; a
  // copy confirmation in progress finishes on the current label.
  function syncBarActions() {
    if (state.expandTableBtn) state.expandTableBtn.hidden = state.activeTarget?.tagName !== 'TABLE' || !!state.tableFocus;
    const btn = state.copyBtn;
    if (!btn) return;
    if (state.activeImage && !state.copySourceHint) {
      btn.setLabel('image', 'Copy image');
      return;
    }
    const scope = copyScope().label;
    const label = scope + (state.copySourceHint ? ' · md' : '');
    const title = state.copySourceHint
      ? `Copy as Markdown: ${scope === 'text' ? 'the whole document' : `the ${scope}`}, for Reddit or GitHub`
      : undefined;
    btn.setLabel(label, title);
  }

  // `source` copies the markdown source of the scope verbatim (comments and
  // un-sent edits live in the sidecar, so they stay out either way); the flash
  // on the bar button says which copy fired.
  async function copyDocBody(source) {
    if (state.activeImage && !source) {
      const image = state.activeImage;
      focusCopyTarget();
      await copyImageToClipboard(image);
      return;
    }
    const scope = copyScope();
    // A source slice keeps the blank lines the file puts around a section
    // (after its heading, before the next); pasted, they read as padding.
    const plain = source || scope.raw ? String(scope.src || '') : buildMessageText(scope.src);
    const text = plain.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');
    if (!text.trim()) return '∅';
    // The markdown source is text by definition; every other copy also
    // carries the rich flavor, whatever the scope holds.
    const html = source ? '' : scope.raw ? buildRichSelectionCopy(state.activeSelection) : buildRichCopy(scope.src);
    focusCopyTarget();
    const confirmation = source ? '✓ md' : '✓';
    if (html && navigator.clipboard.write && window.ClipboardItem) {
      try {
        await navigator.clipboard.write([new window.ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        })]);
        return confirmation;
      } catch {} // A host without rich clipboard support still gets the text.
    }
    await navigator.clipboard.writeText(text);
    return confirmation;
  }

  // A bar click moved focus to the button; the armed target keeps taking
  // its keys from the shell.
  function focusCopyTarget() {
    if (state.activeTarget && state.shell) {
      focusViewer();
    }
  }

  // When an edit ends with no live strike-in-place marks (its content was
  // replaced wholesale rather than struck), derive the overlay by diffing the
  // block's original rendered text against the edited text and striking that
  // difference in place on a fresh render of the frozen block. Returns the
  // marked innerHTML, or null for a no-op / unmappable edit.
  function buildDerivedOverlayHtml(session) {
    const origRendered = session.origRendered || '';
    const edited = getSearchableTextNodes(session.el).text.replace(/\u00a0/g, ' ');
    // Collapse whitespace on both sides: the block renders soft wraps as spaces,
    // so a caret-placed newline must not read as a change.
    const oldNorm = origRendered.replace(/\s+/g, ' ');
    const newNorm = edited.replace(/\s+/g, ' ');
    if (!oldNorm || oldNorm === newNorm) return null;
    const parts = diffMergedParts(oldNorm, newNorm);
    if (!parts.del && !parts.ins) return null;
    const el = renderBlockElement(blockSourceForRange({ start: session.start, end: session.end }));
    if (!el) return null;
    const segments = [
      { kind: 'text', text: parts.prefix },
      { kind: 'del', text: parts.del },
      { kind: 'ins', text: parts.ins },
      { kind: 'text', text: parts.suffix },
    ];
    if (!decorateMergedIntoBlock(el, segments, 'pending')) return null;
    return serializeMarkedBlock(el);
  }

  function setCaretWithin(el, offset, textOptions) {
    const sel = window.getSelection && window.getSelection();
    const at = getTextPositionWithin(el, Math.max(0, offset), textOptions);
    if (!sel || !at) return;
    try {
      const range = document.createRange();
      range.setStart(at.node, at.offset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  function getEditableCaretOffset(el) {
    const sel = window.getSelection && window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.startContainer)) return null;
    return getTextOffsetWithin(el, range.startContainer, range.startOffset);
  }

  function editableDeleteText(el, start, end) {
    const range = createTextRangeWithin(el, start, end);
    if (!range) return;
    range.deleteContents();
    el.normalize();
    setCaretWithin(el, start);
  }

  function editableInsertText(el, offset, text) {
    const at = getTextPositionWithin(el, offset);
    if (!at || at.node.nodeType !== 3) return;
    at.node.insertData(at.offset, text);
    el.normalize();
    setCaretWithin(el, offset + text.length);
  }

  // Direct editing on the rendered block (docs/dev/maintainer/md-editing-design.md, edit on
  // rendered): the typeset text itself is the editing surface. The entry
  // key acts at the click caret; from there the browser owns typing (IME
  // included). Only plain text may enter — paste is text-only, rich and
  // Strike-in-place editing: a delete strikes the text (never removes it), a
  // keystroke inserts it marked. The marks ARE the edit — no diff, no
  // reconstruction. Scoped to the block; structure never changes.
  // The mark mutators live in edit-marks.js (shared with the review viewer's
  // commit-message editor); this host binds them to its per-action undo.
  const {
    strikeInBlock, eraseInBlock, escapeDelAtCaret, insertMarkedInBlock, insertAtGap, insertLineBreakInBlock,
    eraseTarget, eraseAtCaret, yoursBeside, moveByWord, settleCaretAfterWord, extendByWord, isBetweenWords, restingOffset,
  } = createMarkEngine({ beforeMutate: () => pushEditingUndo() });

  // A caret at rest between the page's words (edit-marks.js) is the block
  // caret: typing there makes a new word with its own spaces. Touching your
  // own text it is the bar, and typing goes on with your text.
  function restCaretBetweenWords(session, offset) {
    if (!session || !session.el || offset == null) return;
    showGapCaret(session, restingOffset(session.el, offset)); // on the space before a word
  }

  function caretOffsetIn(el) {
    const sel = window.getSelection && window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.focusNode)) return null;
    return getTextOffsetWithin(el, sel.focusNode, sel.focusOffset, ON_SCREEN);
  }
  // ——— Action-by-action edit history ———
  // Native undo is blocked on the editing surface (it can't see the marks), so
  // the session keeps its own: the first mutator call in a user action
  // snapshots the block before the change. A strike+insert pair (typing over a
  // selection, paste) lands in the same event, so a microtask latch coalesces
  // it into one step. Escape/Revert still drop the whole session at once.
  // The next mutation joins the current step instead of starting one.
  function joinUndoStep(session) {
    if (session.undoLatch) return;
    session.undoLatch = true;
    queueMicrotask(() => { session.undoLatch = false; syncToCommentButton(session); });
  }

  function pushEditingUndo() {
    const session = state.editing;
    if (!session || !session.el || session.undoLatch) return;
    session.undoLatch = true;
    queueMicrotask(() => { session.undoLatch = false; syncToCommentButton(session); });
    const caret = getEditableCaretOffset(session.el);
    (session.undoStack = session.undoStack || []).push({
      html: session.el.innerHTML,
      caret: caret == null ? 0 : caret,
    });
    session.redoStack = [];
  }

  // One step back (or forward again): swap the live block for the snapshot.
  // The mirror observer re-serializes the counterpart, and the caret re-seat
  // runs the follower — a step whose caret sits on another page flips to it,
  // the same physics as typing there.
  function undoEditingStep(redo) {
    const session = state.editing;
    if (!session || !session.el) return;
    const from = redo ? session.redoStack : session.undoStack;
    if (!from || !from.length) return;
    const caret = getEditableCaretOffset(session.el);
    const to = redo
      ? (session.undoStack = session.undoStack || [])
      : (session.redoStack = session.redoStack || []);
    to.push({ html: session.el.innerHTML, caret: caret == null ? 0 : caret });
    const snap = from.pop();
    clearGapCaret(session);
    session.typedTo = null;
    session.erasedTo = null;
    session.el.innerHTML = snap.html;
    try { session.el.focus({ preventScroll: true }); } catch {}
    setCaretWithin(session.el, snap.caret);
    restCaretBetweenWords(session, caretOffsetIn(session.el));
    syncToCommentButton(session);
  }

  // strikeInBlock / escapeDelAtCaret / insertMarkedInBlock moved to
  // edit-marks.js (bound above with this host's undo hook).
  // serializeMarkedBlock moved to edit-marks.js.

  // The editing surface's own listeners, wired so the session can hand the
  // surface from one article's copy to the other (both wire identically; the
  // returned teardown unwires this copy). Typing is intercepted wholesale:
  // structural inputs are blocked. A first-key Enter breaks the line at the
  // click caret; while editing, Enter sends and Shift+Enter breaks; clicking
  // away commits; Esc reverts.
  function wireEditingSurface(el) {
    const onPaste = (event) => {
      event.preventDefault();
      if (state.editing) { state.editing.typedTo = null; state.editing.erasedTo = null; }
      syncGapCaretToSelection();
      const atGap = clearGapCaret();
      const text = event.clipboardData ? String(event.clipboardData.getData('text/plain') || '') : '';
      const s = window.getSelection && window.getSelection();
      const over = !!(s && s.rangeCount && !s.getRangeAt(0).collapsed);
      if (over) strikeInBlock(el, s.getRangeAt(0), 'after');
      const flat = text.replace(/\s+/g, ' ');
      if (atGap || over) insertAtGap(flat.trim(), el); else insertMarkedInBlock(flat);
    };
    const onBeforeInput = (event) => {
      const t = event.inputType || '';
      const typing = t === 'insertText' || t === 'insertReplacementText' || t === 'insertFromComposition';
      // Any other input ends the typed (or erased) word's step.
      if (!typing && state.editing) state.editing.typedTo = null;
      if (!/^delete(Content|Word)(Backward|Forward)$/.test(t) && state.editing) state.editing.erasedTo = null;
      // Any input ends the gap caret; text typed there makes its own word.
      syncGapCaretToSelection(); // the block caret holds only where it was put
      const atGap = clearGapCaret();
      if (t.indexOf('delete') === 0) {
        event.preventDefault();
        const s = window.getSelection();
        const wasSelection = !!(s && s.rangeCount && !s.getRangeAt(0).collapsed);
        const ranges = event.getTargetRanges ? event.getTargetRanges() : [];
        const sr = ranges && ranges[0];
        // ⌫/Delete (Option/Ctrl+⌫ too) strike or restore a page word whole,
        // and take your own text as the browser would; a selection, and the
        // line deletes, keep the browser's span.
        if (!wasSelection && /^delete(Content|Word)(Backward|Forward)$/.test(t)) {
          const backward = t.endsWith('Backward');
          const session = state.editing;
          // Erasing your own text is a step a word at a time, as typing it
          // is: a press that goes on from where the last left the caret
          // joins its step unless it reaches another word (startsNewWord).
          const target = eraseTarget(el, { backward, range: sr || null });
          const erasing = target && target.yours ? target.text : null;
          const joins = !!session && erasing != null && session.erasedTo != null && session.erasedBack === backward
            && session.erasedTo === caretOffsetIn(el) && !startsNewWord(session.erased, erasing, backward);
          if (joins) joinUndoStep(session);
          if (eraseAtCaret(el, { backward, range: sr || null })) restCaretBetweenWords(session, caretOffsetIn(el));
          if (session) {
            session.erasedTo = erasing != null ? caretOffsetIn(el) : null;
            session.erasedBack = backward;
            session.erased = !joins ? erasing : backward ? erasing + session.erased : session.erased + erasing;
          }
          return;
        }
        if (sr) {
          const r = document.createRange();
          r.setStart(sr.startContainer, sr.startOffset);
          r.setEnd(sr.endContainer, sr.endOffset);
          eraseInBlock(el, r, { backward: t.indexOf('Forward') === -1, selection: wasSelection });
          restCaretBetweenWords(state.editing, caretOffsetIn(el));
        }
        return;
      }
      if (t === 'insertText' || t === 'insertReplacementText' || t === 'insertFromComposition') {
        event.preventDefault();
        // At the block caret, or over a selection, the text is a new word;
        // at the bar (you are typing) it extends your word.
        const s = window.getSelection();
        const over = !!(s && s.rangeCount && !s.getRangeAt(0).collapsed);
        // A typed word is one undo step: a key typed where the last one left
        // the caret joins that step unless it starts the next word
        // (startsNewWord). A composition is a step of its own: in a script
        // written without spaces it is the word.
        const session = state.editing;
        const data = event.data || '';
        const joins = !!session && !atGap && !over && t !== 'insertFromComposition' && session.typedTo != null
          && session.typedTo === caretOffsetIn(el) && !startsNewWord(session.typedWord, data);
        if (joins) joinUndoStep(session);
        if (over) strikeInBlock(el, s.getRangeAt(0), 'after');
        if (atGap || over) insertAtGap(data, el); else insertMarkedInBlock(data);
        if (session) { session.typedTo = caretOffsetIn(el); session.typedWord = joins ? session.typedWord + data : data; }
        return;
      }
      // no new blocks, no formatting, no native undo (it can't see our marks)
      if (t.startsWith('format') || t === 'insertParagraph' || t === 'insertLineBreak'
        || t === 'insertFromDrop' || t === 'insertHorizontalRule'
        || t === 'insertOrderedList' || t === 'insertUnorderedList'
        || t === 'historyUndo' || t === 'historyRedo') {
        event.preventDefault();
      }
    };
    // A press in the live block is the editor's own. In a table the edit is
    // one cell's: a press on another cell goes on to end it (carryPressPastEdit).
    const onMousedown = (event) => {
      const session = state.editing;
      if (session && session.el === el && session.cell
        && !sameCell(cellIndexOf(el, cellOf(event.target, el)), session.cell)) return;
      event.stopPropagation();
    };
    // Inside the live block too, a single click on a gap puts the gap caret
    // there; a click on a word rests the caret after it.
    const onClick = (event) => {
      if (event.detail > 1 || !state.editing || state.editing.el !== el) return;
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.rangeCount && !sel.getRangeAt(0).collapsed) return;
      const gap = gapOffsetAt(el, event.clientX, event.clientY);
      if (gap != null) { showGapCaret(state.editing, gap); return; }
      clearGapCaret();
      restCaretBetweenWords(state.editing, settleCaretAfterWord(el));
    };
    // A selection made inside the open edit covers the page's words whole;
    // an end in your own text stays where it is.
    const onMouseup = () => setTimeout(() => {
      const sel = window.getSelection && window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return;
      const snapped = snapRangeToWords(range, () => el, { exact: (n) => !!markWrapping(n, 'ins.md-pending-ins') });
      if (!snapped) return;
      sel.removeAllRanges();
      sel.addRange(snapped);
    }, 0);
    // A double-click selects a word for a comment, as anywhere else. Its
    // first click, at a word's edge, opened this editor at the gap; while
    // nothing has been typed, the double-click ends the edit and arms the
    // word the browser selected.
    const onDblClick = () => {
      const session = state.editing;
      if (!session || session.el !== el || !session.gapOpened) return;
      if ((session.undoStack && session.undoStack.length) || (session.note || '').trim()) return;
      const sel = window.getSelection && window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      const picked = sel.getRangeAt(0);
      if (!el.contains(picked.startContainer) || !el.contains(picked.endContainer)) return;
      const start = getTextOffsetWithin(el, picked.startContainer, picked.startOffset, ON_SCREEN);
      const end = getTextOffsetWithin(el, picked.endContainer, picked.endOffset, ON_SCREEN);
      const pane = isInSecondaryPane(el) ? 'right' : 'left';
      const { anchorId } = session;
      revertBlockEditor();
      const article = pane === 'right' ? state.secondaryArticle : state.article;
      const target = article && getArticleAnchorById(article, anchorId);
      const word = target && createTextRangeWithin(target, start, end, ON_SCREEN);
      if (!word) return;
      sel.removeAllRanges();
      sel.addRange(word);
      activateSelectionFromDom();
    };
    el.addEventListener('paste', onPaste);
    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('blur', commitEditorOnBlur);
    el.addEventListener('mousedown', onMousedown);
    el.addEventListener('click', onClick);
    el.addEventListener('mouseup', onMouseup);
    el.addEventListener('dblclick', onDblClick);
    el.contentEditable = 'true';
    el.spellcheck = true;
    el.classList.add('md-rendered-editing');
    return () => {
      el.removeEventListener('paste', onPaste);
      el.removeEventListener('beforeinput', onBeforeInput);
      el.removeEventListener('blur', commitEditorOnBlur);
      el.removeEventListener('mousedown', onMousedown);
      el.removeEventListener('click', onClick);
      el.removeEventListener('mouseup', onMouseup);
      el.removeEventListener('dblclick', onDblClick);
      try { el.contentEditable = 'false'; } catch {}
      el.classList.remove('md-rendered-editing');
    };
  }

  // Point the session's mirror at (from → to): every mutation of the editing
  // surface re-serializes into the other article's copy (cleaned, exactly
  // like the resting decoration). Pagination trusts both articles laying out
  // the same content, and the seam repeats a line or two of it — without the
  // mirror the far side of a seam shows stale text while you type. Reflowing
  // text also moves the seam's line boxes, so each tick re-aligns the pages.
  function wireEditingMirror(session, from, to) {
    if (session.mirror) { try { session.mirror.disconnect(); } catch {} session.mirror = null; }
    if (!to || typeof MutationObserver !== 'function') return;
    let seamRaf = 0;
    session.mirror = new MutationObserver(() => {
      to.innerHTML = serializeMarkedBlock(from);
      if (seamRaf) return;
      seamRaf = requestAnimationFrame(() => { seamRaf = 0; syncSecondaryPane(); });
    });
    session.mirror.observe(from, { subtree: true, childList: true, characterData: true });
  }

  // The selection an entry keystroke acts on, as a live range clamped to the
  // block. The native selection's boundaries often rest outside it — a
  // triple-click ends at the NEXT block's start — so clamp rather than reject.
  // A virtual-drag selection has no live range at all; its record rebuilds
  // one. Either way a span reaching past this block strikes the part inside
  // it: editing is per-block.
  function resolveEntrySelectionRange(target, record) {
    const sel = window.getSelection && window.getSelection();
    if (sel && sel.rangeCount && !sel.getRangeAt(0).collapsed) {
      const live = sel.getRangeAt(0);
      let overlaps = false;
      try { overlaps = live.intersectsNode(target); } catch {}
      if (overlaps) {
        const r = live.cloneRange();
        if (!target.contains(r.startContainer)) r.setStart(target, 0);
        if (!target.contains(r.endContainer)) r.setEnd(target, target.childNodes.length);
        if (!r.collapsed) return r;
      }
    }
    if (record && record.selectedText && record.anchorId === getAnchorIdForTarget(target)) {
      const end = record.endAnchorId && record.endAnchorId !== record.anchorId
        ? getSearchableTextNodes(target).text.length
        : record.selectionEnd;
      return createTextRangeWithin(target, record.selectionStart, end);
    }
    return null;
  }

  function openRenderedEditor(target, range, blockSource, entryEvent, clickCaret, entrySelection, entryText = null, startedAt = null) {
    // The block's original text: struck text is still the document's, an
    // insertion is not. A revisit whose marks are all taken back is this
    // text again, so it commits to no edit.
    const origRendered = getSearchableTextNodes(target, ON_SCREEN).nodes
      .filter(({ node }) => !node.parentElement.closest('ins.md-pending-ins'))
      .map(({ node }) => node.nodeValue)
      .join('');
    const anchorId = target.getAttribute('data-md-anchor-id') || '';
    // In a table the edit is the cell's, as a paragraph's is the paragraph's:
    // its own note, its own Revert, a thread of its own when sent. The table
    // stays the live surface (its two copies mirror each other whole), and
    // the caret is kept to that cell (keepCaretInCell).
    const cell = entryCellOf(target, entryEvent, clickCaret, entrySelection, entryText);
    const key = editKey(anchorId, cell);
    const existing = state.blockOverlays.get(key);
    const session = {
      mode: 'rendered',
      el: target,
      textarea: null,
      start: range.start,
      end: range.end,
      blockSource,
      origRendered,
      anchorId,
      cell,
      key,
      note: existing ? (existing.note || '') : '',
      // When the edit was begun (unseenRepliesOn): a reopened one, when it
      // first was; a comment turned edit, when the comment was.
      startedAt: Number.isFinite(startedAt) ? startedAt
        : (existing && Number.isFinite(existing.startedAt) ? existing.startedAt : Date.now()),
      // What To comment needs: a block with no earlier edit converts back, and
      // a selection struck at entry converts back to a comment on it.
      fresh: !existing,
      entrySelection: null,
      gapCaret: null,
    };
    state.editing = session;
    refreshGapHover(); // the pointer turns amber over all of what the edit takes
    // The block's resting note row steps aside: the strip below carries the
    // note while the editor is open (both copies, so the pages stay aligned).
    for (const row of document.querySelectorAll(`.md-pending-note-mark[data-md-edit-key="${escapeSelectorValue(key)}"]`)) row.remove();
    session.unwire = wireEditingSurface(target);
    attachEditingStrip(session, target);
    try { target.focus({ preventScroll: true }); } catch {}
    wireEditingMirror(session, target, getCounterpartAnchorElement(target));
    let followRaf = 0;
    session.caretFollow = () => {
      keepCaretInCell(session);
      syncGapCaretToSelection();
      if (followRaf) return;
      followRaf = requestAnimationFrame(() => { followRaf = 0; followEditingCaret(); });
    };
    document.addEventListener('selectionchange', session.caretFollow);
    showEditingHint();
    enterRenderedEditor(session, target, entryEvent, clickCaret, entrySelection, entryText);
    keepCaretInCell(session); // an entry with no place of its own rests at the block's end
    syncToCommentButton(session);
  }

  // The cell an edit of a table opens in: where its entry acts. The selection
  // it opens over, live or armed, or else the click's caret, which with none
  // given is the block's end.
  function entryCellOf(target, entryEvent, clickCaret, entrySelection, entryText) {
    if (!target || target.tagName !== 'TABLE') return null;
    const cells = target.querySelectorAll('td, th');
    if (!cells.length) return null;
    const typed = typeof entryText === 'string';
    const mutating = typed ? entryText.length > 0 : !!(entryEvent && isMutatingEntryKey(entryEvent));
    let node = null;
    if (mutating || typed || (clickCaret == null && entrySelection)) {
      const over = resolveEntrySelectionRange(target, entrySelection);
      if (over && over.startContainer !== target) node = over.startContainer;
    }
    if (!node) {
      const length = getSearchableTextNodes(target, ON_SCREEN).text.length;
      const caret = Math.max(0, Math.min(clickCaret != null ? clickCaret : length, length));
      const at = getTextPositionWithin(target, caret, ON_SCREEN);
      node = at ? at.node : null;
    }
    return cellIndexOf(target, cellOf(node, target) || (node && node.nodeType === 1 && node.closest ? node.closest('td, th') : null))
      || cellIndexOf(target, cells[cells.length - 1]);
  }

  // An edit of a cell stays in the cell, as an edit of a paragraph stays in
  // the paragraph: the whole table takes the keyboard, so a caret an arrow
  // carried into the next cell is put back at the edge it crossed. Another
  // cell is edited by clicking it, which ends this edit first.
  function keepCaretInCell(session) {
    if (!session || !session.cell || state.editing !== session) return;
    const sel = window.getSelection && window.getSelection();
    const table = session.el;
    const cell = cellAt(table, session.cell);
    const node = sel && sel.rangeCount ? sel.focusNode : null;
    if (!cell || !node || !table.contains(node) || cell.contains(node)) return;
    const FOLLOWING = (window.Node && window.Node.DOCUMENT_POSITION_FOLLOWING) || 4;
    const after = !!(cell.compareDocumentPosition(node) & FOLLOWING);
    const texts = getSearchableTextNodes(cell, ON_SCREEN).nodes;
    const edge = !texts.length
      ? { node: cell, offset: after ? cell.childNodes.length : 0 }
      : (after
        ? { node: texts[texts.length - 1].node, offset: texts[texts.length - 1].node.nodeValue.length }
        : { node: texts[0].node, offset: 0 });
    try {
      if (!sel.isCollapsed && cell.contains(sel.anchorNode) && typeof sel.extend === 'function') {
        sel.extend(edge.node, edge.offset);
        return;
      }
      const range = document.createRange();
      range.setStart(edge.node, edge.offset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  // What a session's edit is in: the block, or the one cell of a table.
  function sessionScope(session) {
    return (session && session.cell && cellAt(session.el, session.cell)) || (session && session.el) || null;
  }

  // The entry: the key (or a comment card's text) that opened the editor acts
  // at the click caret or over the armed selection, as it would inside.
  function enterRenderedEditor(session, target, entryEvent, clickCaret, entrySelection, entryText) {
    const k = entryEvent ? entryEvent.key : '';
    // A comment card switching to an edit hands over its typed text (entryText):
    // it enters as those keystrokes would have. Empty text is the bare switch —
    // the selection comes back live inside the editor, ready to be typed over.
    const typed = typeof entryText === 'string';
    const mutating = typed ? entryText.length > 0 : !!(entryEvent && isMutatingEntryKey(entryEvent));
    // The entry keystroke strikes/inserts in place, exactly like every keystroke
    // after it — with a selection (live or virtual-drag record), ⌫/Delete
    // erases the whole selection and a printable key types over it
    // (strike + insert).
    if (mutating || typed) {
      const entryRange = resolveEntrySelectionRange(target, entrySelection);
      if (entryRange) {
        session.entrySelection = { text: entryRange.toString(), record: entrySelection };
        if (!mutating) {
          const s = window.getSelection && window.getSelection();
          if (s) { s.removeAllRanges(); s.addRange(entryRange); }
          return;
        }
        if (!typed && (k === 'Backspace' || k === 'Delete')) {
          eraseInBlock(target, entryRange, { backward: k === 'Backspace', selection: true, repeat: !!entryEvent.repeat });
          restCaretBetweenWords(session, caretOffsetIn(target));
          return;
        }
        // Typed over, the selection strikes and your words come in as their
        // own word after it.
        strikeInBlock(target, entryRange, 'after');
        if (typed) insertAtGap(entryText, target);
        else if (k === 'Enter') insertLineBreakInBlock();
        else insertAtGap(k, target);
        if (k !== 'Enter') { // the keys after it join its step, to the end of its word
          session.typedTo = caretOffsetIn(target);
          session.typedWord = typed ? entryText : k;
        }
        return;
      }
    }
    // The click caret counts struck text (it is on screen), so an entry ⌫
    // just past a strike reaches the strike, as it would inside the editor.
    const screenLength = getSearchableTextNodes(target, ON_SCREEN).text.length;
    const caret = Math.max(0, Math.min(clickCaret != null ? clickCaret : screenLength, screenLength));
    setCaretWithin(target, caret, ON_SCREEN);
    if (!mutating) return;
    if (typed) {
      insertAtGap(entryText, target);
      return;
    }
    if (k === 'Backspace' || k === 'Delete') {
      eraseAtCaret(target, { backward: k === 'Backspace', repeat: !!entryEvent.repeat });
      restCaretBetweenWords(session, caretOffsetIn(target));
    } else if (k === 'Enter') {
      insertLineBreakInBlock();
    } else {
      insertAtGap(k, target);
    }
  }

  // Editing an element commits only when focus leaves the whole edit apparatus —
  // the block being edited plus its control. Moving within it (into the note, a
  // button, or back to the text) keeps the edit live. Shared by the block editor
  // and the note field so either can hand focus to the other.
  function commitEditorOnBlur(event) {
    const to = event && event.relatedTarget;
    if (to && state.editing) {
      const { strip, el } = state.editing;
      if (strip && strip.contains(to)) return;
      // A handover focuses the other copy: session.el already points there.
      if (el && (el === to || (el.contains && el.contains(to)))) return;
    }
    commitBlockEditor();
  }

  // The edit's control is one thing across its whole life: the same composer
  // bubble a revisit shows — note textarea + Undo + Send — sitting inline under
  // the block while you edit, so making and revisiting an edit look identical.
  // The note you type here rides onto the committed hunk. Stored on the session
  // so commit/revert removes it.
  function attachEditingStrip(session, editorEl) {
    const holder = document.createElement('div');
    holder.className = 'md-pending-strip md-editing-strip';
    holder.addEventListener('mousedown', (event) => event.stopPropagation());
    // Send flushes the whole batch — this edit plus everything queued — so the
    // label counts when that is more than one (the comment composer's grammar).
    // A revisited block is already in blockOverlays; a fresh edit is not yet.
    const batchCount = sendsWithIt()
      + (state.blockOverlays.has(session.key) ? 0 : 1);
    const composer = createComposer({
      placeholder: 'Note for the agent about this edit...',
      seed: session.note || '',
      rows: 2,
      onInput: () => {
        autoGrowTextarea(composer.textarea);
        session.note = composer.textarea.value;
        syncToCommentButton(session);
        syncEditingStripSpacer(session);
        syncSecondaryPane();
      },
      actions: [
        // Revert drops the whole edit (the block's, or in a table the
        // cell's), an earlier one reopened here included; Esc backs out of
        // this session only.
        { label: 'Revert', onClick: () => { const { key } = session; revertBlockEditor(); undoOverlay(key); } },
        { label: batchCount > 1 ? `Send all (${batchCount})` : 'Send', shortcut: shiftModEnterLabel(), primary: true, title: 'Enter', onClick: () => { commitBlockEditor(); sendEditBatch({ host: composer.root }); } },
        toPromptAction(() => { commitBlockEditor(); sendEditBatch({ toPrompt: true, host: composer.root }); }),
        // The mirror of the comment card's To edit, present only while the
        // edit is one a comment could have made (syncToCommentButton).
        {
          label: 'To comment',
          key: 'e',
          shortcut: modKeyLabel('e'),
          title: 'Take what you typed out of the page into a comment',
          onClick: () => convertEditToComment(),
        },
      ],
    });
    session.toCommentButton = Array.from(composer.root.querySelectorAll('.cu-btn'))
      .find((b) => b.textContent.startsWith('To comment')) || null;
    // Buttons must not steal focus from the editor (that blur would commit
    // before the click) — mousedown-preventDefault, as the old pill did.
    composer.root.querySelectorAll('.cu-btn').forEach((b) => {
      b.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); });
    });
    // The note hands focus back to the text or a button without committing;
    // leaving the apparatus entirely commits (mirrors the editor's blur guard).
    composer.textarea.addEventListener('blur', (event) => {
      const to = event.relatedTarget;
      // The live surface may have handed over to the block's other copy since
      // the strip was attached — judge against the session's current surface.
      const surface = state.editing ? state.editing.el : editorEl;
      if (to && (surface === to || (surface && surface.contains && surface.contains(to)) || holder.contains(to))) return;
      if (state.editing) commitBlockEditor();
    });
    if (session.cell) {
      // The strip is under the table or at the screen's edge, not at the
      // cell: it says which cell its note is about.
      const where = document.createElement('div');
      where.className = 'md-editing-cell';
      where.textContent = cellLabel(editorEl, session.cell);
      holder.appendChild(where);
    }
    holder.appendChild(composer.root);
    session.strip = holder;
    session.composer = composer;
    if (editorEl && editorEl.parentNode) editorEl.insertAdjacentElement('afterend', holder);
    else (state.spreadLayout || document.body).appendChild(holder);
    // Entry moves nothing (the caret is where you clicked): a seat below the
    // fold pins as an overlay instead of scrolling the page to chase it.
    updateEditingStripSeat();
    syncSecondaryPane();
    return holder;
  }

  // The bar names the mode the caret is in: an open editor takes letters.
  function showEditingHint() {
    hideHint();
    if (!state.barHint) return;
    state.barHint.textContent = 'typing edits · Esc reverts';
    state.barHint.classList.add('on');
    state.hint = state.barHint;
  }

  // The insertions of a session, outermost only (a line-break atom nests).
  function sessionInsertions(el) {
    return Array.from(el.querySelectorAll('ins.md-pending-ins'))
      .filter((ins) => !(ins.parentElement && ins.parentElement.closest('ins.md-pending-ins')));
  }

  // An edit converts to a comment while it is one a comment could have made:
  // text typed at one spot, or over the one selection the editor opened on,
  // on a block that held no earlier edit, with no note. So To edit and To
  // comment always undo each other; anything more would be dropped.
  function editConvertsToComment(session) {
    if (!session || !session.el || !session.fresh) return false;
    if (session.note && session.note.trim()) return false;
    const el = sessionScope(session);
    const inss = sessionInsertions(el);
    if (inss.length > 1) return false;
    const dels = Array.from(el.querySelectorAll('del.md-pending-del'));
    if (!dels.length) return true;
    const entry = session.entrySelection;
    if (!entry || !entry.record) return false;
    try {
      // The strikes are exactly the selection, in one run...
      const span = document.createRange();
      span.setStartBefore(dels[0]);
      span.setEndAfter(dels[dels.length - 1]);
      if (span.toString() !== entry.text) return false;
      if (!inss.length) return true;
      // ...and the typing follows it directly.
      const FOLLOWING = (window.Node && window.Node.DOCUMENT_POSITION_FOLLOWING) || 4;
      if (!(dels[dels.length - 1].compareDocumentPosition(inss[0]) & FOLLOWING)) return false;
      const between = document.createRange();
      between.setStartAfter(dels[dels.length - 1]);
      between.setEndBefore(inss[0]);
      return between.toString() === '';
    } catch {
      return false;
    }
  }

  function syncToCommentButton(session = state.editing) {
    if (!session || !session.toCommentButton) return;
    session.toCommentButton.hidden = !editConvertsToComment(session);
  }

  // To comment: what was typed leaves the page and opens as a comment, on the
  // selection the editor struck or else on the block.
  function convertEditToComment() {
    const session = state.editing;
    if (!editConvertsToComment(session)) return false;
    const scope = sessionScope(session);
    const inss = sessionInsertions(scope);
    const text = inss.length ? inss[0].textContent.trim() : '';
    const struck = !!scope.querySelector('del.md-pending-del');
    const record = struck ? session.entrySelection.record : null;
    const pane = isInSecondaryPane(session.el) ? 'right' : 'left';
    const { anchorId } = session;
    // Words typed into a table go to a comment on the cell they were typed in.
    const cellIndex = session.cell;
    const { startedAt } = session;
    revertBlockEditor();
    const article = pane === 'right' ? state.secondaryArticle : state.article;
    const target = article && getArticleAnchorById(article, anchorId);
    if (!target) return false;
    if (record) {
      const recordArticle = record.pane === 'right' ? state.secondaryArticle : state.article;
      const recordTarget = (recordArticle && getArticleAnchorById(recordArticle, record.anchorId)) || target;
      if (!activateSelectionFromRecord({ ...record, target: recordTarget })) return false;
    } else {
      armBlock(target, { cell: cellAt(target, cellIndex) });
    }
    return openCommentCard(text, { startedAt });
  }

  // Why a block refuses the in-place editor, as its toast line; '' when it
  // edits. A sealed block holds a sent edit awaiting the agent — its content
  // can't be re-edited in place (roll back to change). Notes and comments still
  // route through their own paths, so only the in-place editor is blocked. The
  // typeset text is the editing surface; an image-only block has none to
  // strike or hang an insertion on, so it takes comments, not in-place edits.
  function blockEditBlockedReason(target, cell = null) {
    if (target.closest && target.closest('.md-sealed')) return 'This edit is sent — awaiting the agent';
    // In a table the seal is a cell's: its other cells still edit.
    if (cell && cell.classList.contains('md-sealed')) return 'This edit is sent — awaiting the agent';
    if (!getRenderedText(target).trim()) return 'An image block takes comments, not edits';
    return '';
  }

  // Why a target, with the selection on it, takes comments only (a block or
  // cell whose sent edit awaits the agent, an image block), or ''. There a
  // selection is armed as a clicked block is: every key typed comments,
  // and the comment card offers no To edit.
  function commentsOnlyReason(target, selection = state.activeSelection) {
    if (!target) return '';
    return blockEditBlockedReason(target, cellAt(target, entryCellOf(target, null, null, selection, null)));
  }
  function takesCommentsOnly(target, selection) {
    return !!commentsOnlyReason(target, selection);
  }

  // entryText: a comment card switching to an edit hands its typed text in
  // here; it enters the block exactly as those keystrokes would have, had the
  // first one been an editing key (see openRenderedEditor).
  function openBlockEditor(target, entryEvent, { entryText = null, caret = null, startedAt = null } = {}) {
    if (state.editing || !target) return;
    // A virtual-drag selection has no live DOM range — it exists only in the
    // armed record, which the target clear below wipes. Carry it in by hand.
    const entrySelection = state.activeSelection;
    const blocked = blockEditBlockedReason(target,
      cellAt(target, entryCellOf(target, entryEvent, caret, entrySelection, entryText)));
    if (blocked) {
      if (typeof showToast === 'function') showToast(blocked);
      return;
    }
    const range = getBlockSourceRange(target);
    if (!range) return;
    hideHint();
    clearActiveTarget();
    // Every block edits in place on its frozen rendered surface — markup blocks
    // (bold, links, lists) strike like prose. There is no source-textarea
    // fallback; the source is never touched.
    const blockSource = blockSourceForRange(range);
    openRenderedEditor(target, range, blockSource, entryEvent, caret, entrySelection, entryText, startedAt);
  }

  function commitBlockEditor() {
    const session = state.editing;
    if (!session) return;
    state.editing = null;
    refreshGapHover();
    clearGapCaret(session);
    hideHint();
    releaseEditingFollowers(session);
    removeEditingStrip(session);
    try { session.el.contentEditable = 'false'; } catch {}
    settleGapInsertions(session.el);
    const anchorId = session.anchorId;
    const note = session.note && session.note.trim() ? session.note.trim() : '';
    // Strike-in-place left exact del/ins marks on the block: keep them verbatim
    // as the overlay (the decoration IS what you struck, never a re-derived diff).
    // A whole-text replacement with no marks (e.g. a programmatic edit) derives
    // its overlay by diffing the original rendered text against the edit.
    let html = null;
    if (session.cell) {
      commitTableCells(session, note);
    } else {
      if (session.el.querySelector('del.md-pending-del, ins.md-pending-ins')) {
        const serialized = serializeMarkedBlock(session.el);
        if (/<del|<ins/.test(serialized)) html = serialized;
      } else {
        html = buildDerivedOverlayHtml(session);
      }
      const before = anchorId && state.blockOverlays.get(anchorId);
      if (anchorId && html) {
        state.blockOverlays.set(anchorId, {
          anchorId, cell: null, html, note, startedAt: session.startedAt, threadId: (before && before.threadId) || null,
        });
      } else if (anchorId) state.blockOverlays.delete(anchorId);
    }
    reapplyEditDecorations();
    applyPendingMarkdownRefreshIfReady();
    syncDrafts();
    // The edit is done; typing means the prompt again. Without this, focus
    // dies on <body> and the keyboard reaches nothing (a commit-adjacent
    // click that targets a block re-takes focus right after, by design).
    releaseKeyboard();
  }

  // A table's edits rest a cell at a time. The live table holds every cell's
  // marks, this session's and the ones resting from before, so each cell is
  // read back as it stands: one with marks is an edit, with the note it had
  // (the session's cell takes the session's); one with none is none.
  function commitTableCells(session, note) {
    const table = session.el;
    const { anchorId } = session;
    const kept = new Set();
    for (const cell of table.querySelectorAll('td, th')) {
      if (!cell.querySelector('del.md-pending-del, ins.md-pending-ins')) continue;
      const index = cellIndexOf(table, cell);
      const html = serializeMarkedBlock(cell);
      if (!index || !/<del|<ins/.test(html)) continue;
      const key = editKey(anchorId, index);
      const before = state.blockOverlays.get(key);
      const mine = sameCell(index, session.cell);
      state.blockOverlays.set(key, {
        anchorId, cell: index, html, note: mine ? note : ((before && before.note) || ''),
        startedAt: (!mine && before && Number.isFinite(before.startedAt)) ? before.startedAt : session.startedAt,
        threadId: (before && before.threadId) || null,
      });
      kept.add(key);
    }
    for (const [key, ov] of Array.from(state.blockOverlays)) {
      if (ov.anchorId === anchorId && ov.cell && !kept.has(key)) state.blockOverlays.delete(key);
    }
  }

  // A full-screen view covers the prompt, so there the keyboard stays with
  // the viewer: Esc and the scroll keys go on working.
  function releaseKeyboard() {
    if (fullViewState()) focusViewer();
    else if (typeof focusTerminal === 'function') focusTerminal();
  }

  function releaseEditingFollowers(session) {
    if (session.mirror) { try { session.mirror.disconnect(); } catch {} }
    if (session.caretFollow) document.removeEventListener('selectionchange', session.caretFollow);
    if (session.unwire) { try { session.unwire(); } catch {} }
  }

  function revertBlockEditor() {
    if (!state.editing) return;
    const session = state.editing;
    state.editing = null;
    refreshGapHover();
    clearGapCaret(session);
    hideHint();
    releaseEditingFollowers(session);
    removeEditingStrip(session);
    try { session.el.contentEditable = 'false'; } catch {}
    // Nothing committed to the overlay map: a re-layout from the frozen doc
    // drops the in-progress marks and restores any prior overlay untouched.
    reapplyEditDecorations();
    applyPendingMarkdownRefreshIfReady();
    releaseKeyboard();
  }

  // Drop a committed edit: remove its overlay and re-decorate. The source was
  // never touched, so there is nothing to un-splice.
  function undoOverlay(key) {
    if (!key || !state.blockOverlays.has(key)) return;
    state.blockOverlays.delete(key);
    reapplyEditDecorations();
    applyPendingMarkdownRefreshIfReady();
    syncDrafts();
  }

  // layoutSpread freezes while comments are queued (its innerHTML rebuild would
  // wipe their marks). For a local edit re-render that must show through — a
  // commit, revert, or strip toggle on a block that also carries a comment —
  // rebuild anyway, then re-anchor each queued mark onto the fresh DOM by its
  // stable anchorId. Without this the edit is neither shown nor rollback-able.
  // seats (comment → its blocks in the new document, planRefreshThroughQueue)
  // carry the marks across a document refresh, whose ids count blocks from the
  // top.
  function relayoutThroughQueuedComments(seats = null) {
    const queued = state.queuedComments.splice(0);
    for (const c of queued) {
      c.card = null; c.cardCounterpart = null; c.placeholder = null;
      const seat = seats && seats.get(c);
      if (!seat) continue;
      c.anchorId = seat.start.id;
      c.endAnchorId = seat.end.id;
      c.sourceStartLine = seat.start.startLine;
      if (Number.isFinite(seat.selectionStart)) {
        c.selectionStart = seat.selectionStart;
        c.selectionEnd = seat.selectionEnd;
      }
    }
    layoutSpread();
    if (!queued.length) return;
    state.queuedComments.push(...queued);
    for (const c of queued) {
      const article = c.pane === 'right' ? state.secondaryArticle : state.article;
      const target = article && getArticleAnchorById(article, c.anchorId);
      if (!target) continue; // anchor gone (rare) — the mark returns on the next full render
      c.target = target;
      // A selection seated by a refresh was found in the new source's own
      // text; any other keeps the place it had there (textReadings).
      if (isOneBlockSelection(c)) {
        const seat = seats && seats.get(c);
        if (seat && Number.isFinite(seat.selectionStart)) {
          c.sourceStart = seat.selectionStart;
          c.sourceEnd = seat.selectionEnd;
        }
        const drawn = spanAcrossReadings(target, c.sourceStart, c.sourceEnd, 'source', 'drawn');
        if (drawn) {
          c.selectionStart = drawn.start;
          c.selectionEnd = drawn.end;
        }
      }
      if (seats && seats.has(c)) {
        // Send quotes the block as it reads now, which is what the user saw
        // when they sent: the agent and the thread anchor find it on the page.
        c.targetText = getRenderedText(target);
        c.imageAnchor = imageAnchorForTarget(target);
        c.sectionHierarchy = getSectionHierarchyForTarget(target); // a heading may have been renamed
      }
      createQueuedMarkdownCommentCard(c);
    }
    // Their drafts follow them to where the refresh put them.
    if (seats) syncDrafts();
  }

  // Re-apply pending edit decorations after a commit, revert, or undo. The
  // source is frozen, so the doc never re-renders here: a fresh layout from the
  // frozen doc gives a clean slate, then the overlays paint back on. A comment
  // target left by the commit click must not gate this (layoutSpread skips while
  // a target is active), so clear it first.
  function reapplyEditDecorations() {
    clearActiveTarget();
    relayoutThroughQueuedComments();
  }

  // In-place pending view: the blocks a hunk touches are replaced by a
  // Whitespace-collapsed view of a string with index maps both ways, so
  // source offsets (which may carry stray spaces an edit left behind, or
  // newlines that render as spaces) translate to DOM text offsets.
  function wsProfile(text) {
    let out = '';
    const toOrig = [];
    const toCollapsed = new Array(text.length + 1);
    for (let i = 0; i < text.length; i += 1) {
      toCollapsed[i] = out.length;
      if (/\s/.test(text[i])) {
        if (out === '' || out.endsWith(' ')) continue;
        out += ' ';
      } else {
        out += text[i];
      }
      toOrig.push(i);
    }
    toCollapsed[text.length] = out.length;
    if (out.endsWith(' ')) { out = out.slice(0, -1); toOrig.pop(); }
    toOrig.push(text.length);
    return { text: out, toOrig, toCollapsed };
  }

  // Decorate a block IN PLACE with a merged edit, striking deleted words and
  // marking inserted ones without re-rendering. The frozen block shows the
  // ORIGINAL (pre-edit) text (prefix + del + suffix), so we match that, wrap
  // each del span where it sits, and splice each ins in beside it. Inline markup
  // (bold, links) survives; only the edited words are touched. Whitespace is
  // elastic (a source newline renders as a space) and an untouched ATX heading
  // marker is skipped. Returns false when the original text is not found
  // uniquely at a line boundary (a stale thread whose text moved on falls back
  // to the box).
  function decorateMergedIntoBlock(el, segments, kind) {
    let segs = segments;
    // OLD text = prefix + del + suffix (what the frozen block currently shows).
    let oldText = segments.map((g) => (g.kind === 'ins' ? '' : g.text)).join('');
    const marker = oldText.match(/^#{1,6} /);
    if (marker) {
      const first = segments[0];
      if (!first || first.kind !== 'text' || first.text.length < marker[0].length) return false;
      oldText = oldText.slice(marker[0].length);
      segs = [{ kind: 'text', text: first.text.slice(marker[0].length) }, ...segments.slice(1)];
    }
    const domText = getSearchableTextNodes(el).text;
    const R = wsProfile(domText);
    const S = wsProfile(oldText);
    if (!S.text) return false;
    const found = R.text.indexOf(S.text);
    if (found === -1 || R.text.indexOf(S.text, found + 1) !== -1) return false;
    // The original text is a whole line; it may only match at line boundaries in
    // the block. A prefix match inside a longer line (a stale sent thread whose
    // text half-survives) must fall through, not strike live text.
    const startOrig = R.toOrig[found];
    const endC = found + S.text.length;
    const endOrig = endC < R.toOrig.length ? R.toOrig[endC] : domText.length;
    if (startOrig > 0 && domText[startOrig - 1] !== '\n') return false;
    if (endOrig < domText.length && !/^\s*(\n|$)/.test(domText.slice(endOrig))) return false;
    // Where the block still reads exactly as it was sent, an OLD offset is a
    // place in its text as it stands, white space and all. Place is all that
    // tells an empty table cell from the cells beside it (each is a line
    // break in the text): elastic, words typed into one would be put back in
    // the next cell that has text.
    const exactAt = domText.indexOf(oldText);
    const exact = exactAt !== -1 && domText.indexOf(oldText, exactAt + 1) === -1;
    // Map an OLD collapsed offset to an index into the ORIGINAL visible text.
    const mapToDom = (off) => {
      if (exact) return exactAt + Math.min(off, oldText.length);
      const c = Math.min(S.toCollapsed[Math.min(off, oldText.length)], S.text.length);
      return R.toOrig[Math.min(found + c, R.text.length)];
    };
    // Where a span ending at an OLD offset ends: one past its last character.
    // The position that offset maps to is where the next character starts,
    // which is past any whitespace between the two, and for a block's last
    // word past the line breaks that close a table.
    const mapEndToDom = (off) => {
      if (exact) return exactAt + Math.min(off, oldText.length);
      const c = Math.min(S.toCollapsed[Math.min(off, oldText.length)], S.text.length);
      return c > 0 ? R.toOrig[found + c - 1] + 1 : R.toOrig[found];
    };
    // Transactional: a midway failure must not leave partial marks behind (the
    // box fallback renders next to whatever survived otherwise).
    const inserted = [];
    const rollback = () => {
      for (const node of inserted) {
        const parent = node.parentNode;
        if (!parent) continue;
        if (node.tagName === 'DEL') {
          while (node.firstChild) parent.insertBefore(node.firstChild, node);
        }
        node.remove();
        if (parent.normalize) parent.normalize();
      }
    };
    try {
      // offset walks OLD collapsed coordinates (prefix and del advance it; an ins
      // is zero-width in OLD). shift tracks how the applied marks have changed the
      // live visible length to the LEFT (a struck del leaves the walker's text, an
      // inserted ins joins it), so an original index maps to live as index+shift.
      let offset = 0;
      let shift = 0;
      for (const seg of segs) {
        if (seg.kind === 'text') {
          offset += seg.text.length;
        } else if (seg.kind === 'del') {
          if (seg.text) {
            const domS = mapToDom(offset);
            const domE = mapEndToDom(offset + seg.text.length);
            // The range ends in the text node of the strike's last character.
            // An end taken as a position rests at the start of the node
            // after, and for a word that closes a table cell, or a bold or
            // linked run, that is outside the element holding the word: the
            // range takes in half an element, which no <del> can wrap.
            const from = getTextPositionWithin(el, domS + shift);
            const last = domE > domS ? getTextPositionWithin(el, domE + shift - 1) : null;
            if (!from || !last) throw new Error('unmappable');
            const range = document.createRange();
            range.setStart(from.node, from.offset);
            range.setEnd(last.node, last.offset + 1);
            const delEl = document.createElement('del');
            delEl.className = kind === 'sent' ? 'md-sent-del' : 'md-pending-del';
            range.surroundContents(delEl);
            inserted.push(delEl);
            shift -= (domE - domS);
          }
          offset += seg.text.length;
        } else if (seg.kind === 'ins') {
          if (seg.text) {
            const at = getTextPositionWithin(el, mapToDom(offset) + shift);
            const insEl = document.createElement('ins');
            insEl.className = kind === 'sent' ? 'md-sent-ins' : 'md-pending-ins';
            insEl.textContent = seg.text;
            if (at) {
              const r = document.createRange();
              r.setStart(at.node, at.offset);
              r.collapse(true);
              r.insertNode(insEl);
            } else {
              // No text is left to find it a place in: every word here is
              // struck (one table cell, replaced whole). It follows the
              // strike.
              const struck = inserted[inserted.length - 1];
              if (!struck || !struck.parentNode) throw new Error('unmappable');
              struck.insertAdjacentElement('afterend', insEl);
            }
            inserted.push(insEl);
            shift += insEl.textContent.length;
          }
        }
      }
    } catch {
      rollback();
      return false;
    }
    el.classList.add(kind === 'sent' ? 'md-sent-block' : 'md-pending-block');
    return true;
  }

  // Every edit rests with a low-profile line, like a comment does. It carries the
  // note (the one thing the in-place marks don't already show); with no note it
  // shows a muted prompt, so a bare edit is still a discoverable handle to its
  // control. Click reopens the edit with the note in hand: the same editor and
  // strip a click on the marks opens.
  function buildEditNoteRow(key, ov, where = '') {
    const { anchorId, cell } = ov;
    const noteText = String(ov.note || '').split('\n')[0].replace(/\s+/g, ' ').trim();
    const row = document.createElement('div');
    row.className = noteText ? 'md-pending-note-mark' : 'md-pending-note-mark empty';
    row.dataset.mdHunkKey = anchorId; // the block it rests under
    row.dataset.mdEditKey = key; // the edit it is the note of
    if (where) {
      // A table's rows are one to an edited cell: each says which.
      const label = document.createElement('span');
      label.className = 'md-anno-cell';
      label.textContent = where;
      row.append(label);
    }
    const text = document.createElement('span');
    text.className = 'md-anno-text';
    // First line, whitespace collapsed: same normalization as a comment's resting
    // row, so a multi-line note truncates the same way (CSS ellipsis trims the
    // width). The full note stays in the tooltip.
    text.textContent = noteText || 'Add a note for the agent';
    row.append(text);
    row.title = noteText || 'Add a note for the agent';
    row.addEventListener('mousedown', (event) => event.stopPropagation());
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      const article = row.closest('.md-viewer-body');
      const block = article && getArticleAnchorById(article, anchorId);
      if (!block || state.editing) return;
      settleActiveCardForClick();
      // A cell's edit opens in its cell, the caret at the cell's end.
      const at = cell ? cellAt(block, cell) : null;
      const caret = at
        ? getTextOffsetWithin(block, at, 0, ON_SCREEN) + getSearchableTextNodes(at, ON_SCREEN).text.length
        : null;
      openEditorAt(block, caret, { focusNote: true });
    });
    return row;
  }

  // An edit's unit is the block, and in a table the cell: named by its place,
  // row and column, which both copies of the table and a fresh layout of it
  // share while the edits wait (the source is frozen under them).
  function editKey(anchorId, cell) {
    return cell ? `${anchorId}#r${cell.row}c${cell.col}` : String(anchorId || '');
  }

  function sameCell(a, b) {
    return !!a && !!b && a.row === b.row && a.col === b.col;
  }

  // A cell's text as the document has it: words waiting to be added left out.
  function cellSourceText(cell) {
    if (!cell) return '';
    return getSearchableTextNodes(cell, ON_SCREEN).nodes
      .filter(({ node }) => !node.parentElement.closest('ins.md-pending-ins, ins.md-sent-ins'))
      .map(({ node }) => node.nodeValue)
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // A cell named for a reader: its column's header, then its row by the
  // row's first cell.
  function cellLabel(table, index) {
    const row = table && index ? table.querySelectorAll('tr')[index.row] : null;
    if (!row) return '';
    const head = table.tHead && table.tHead.rows[0];
    const column = head && head.children[index.col] ? cellSourceText(head.children[index.col]) : '';
    if (row === head) return [column, 'header'].filter(Boolean).join(' · ');
    return [column, cellSourceText(row.children[0])].filter(Boolean).join(' · ');
  }

  // The edits that wait, in the order they were made; a table's cells
  // together where its first was, in the table's own order.
  function pendingEditEntries() {
    const entries = Array.from(state.blockOverlays.entries());
    const out = [];
    const done = new Set();
    for (const [key, ov] of entries) {
      if (done.has(key)) continue;
      if (!ov.cell) { out.push([key, ov]); done.add(key); continue; }
      const cells = entries.filter(([, other]) => other.cell && other.anchorId === ov.anchorId)
        .sort(([, a], [, b]) => a.cell.row - b.cell.row || a.cell.col - b.cell.col);
      for (const entry of cells) { out.push(entry); done.add(entry[0]); }
    }
    return out;
  }

  // Paint every pending overlay onto its block by the stable anchorId (the
  // source is frozen, so ids are stable across renders). Each overlay is the
  // exact struck/inserted markup; set it as the block's content, or in a
  // table as its cell's, then rest a note row under the block: one row to an
  // edit, so a table's are one to an edited cell, in the table's order. A
  // strike-in-place edit is single-block and always has an overlay, so there
  // is no diff enumeration here.
  function renderPendingDiffBlocks() {
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article) continue;
      for (const el of article.querySelectorAll('.md-pending-note-mark')) el.remove();
    }
    if (!state.blockOverlays.size) return;
    const entries = pendingEditEntries();
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article) continue;
      const lastRow = new Map(); // block → the last note row put under it
      for (const [key, ov] of entries) {
        const el = getArticleAnchorById(article, ov.anchorId);
        const seat = el && ov.cell ? cellAt(el, ov.cell) : el;
        if (!el || !seat) continue;
        seat.innerHTML = ov.html;
        el.classList.add('md-pending-block');
        el.dataset.mdHunkKey = ov.anchorId;
        const row = buildEditNoteRow(key, ov, ov.cell ? cellLabel(el, ov.cell) : '');
        if (ov.cell) stampCell(row, el, seat);
        (lastRow.get(el) || el).insertAdjacentElement('afterend', row);
        lastRow.set(el, row);
      }
    }
  }

  // The exact marks the user struck, as the envelope body: the passage in
  // rendered form with <del>/<ins> in place (markup tags dropped; the user
  // marked what they saw, and the agent maps it to the source).
  // overlayToEnvelope moved to edit-marks.js.

  // One edit thread from an overlay: its exact marks as the [Edit] envelope. The
  // ATX heading marker (if any) is restored from the frozen source so the agent's
  // target is unambiguous. The block is anchored by its frozen rendered text.
  // A table's edit is a cell's: the envelope is the cell with its marks, and
  // the anchor is the one a quote from that cell has (tableContextFor): the
  // cell's text, its row as the context, its column's header. An empty cell
  // has no text to quote, so its row stands for it and the column tells
  // which of the row's cells it is.
  function buildEditThreadPayload(ov, finalDoc, finalText) {
    const { anchorId } = ov;
    const anchors = finalDoc && Array.isArray(finalDoc.anchors) ? finalDoc.anchors : [];
    const a = anchors.find((an) => an.id === anchorId);
    if (!a) return null;
    const blockSource = finalText.split('\n').slice(a.startLine - 1, a.endLine).join('\n');
    const marker = (blockSource.match(/^#{1,6} /) || [''])[0];
    const inner = overlayToEnvelope(ov.html);
    const rendered = renderBlockElement(blockSource);
    const snippet = rendered ? getSearchableTextNodes(rendered).text : '';
    let heading = '';
    const hierarchy = getSectionHierarchyForLine(finalDoc.headings, a.startLine);
    if (Array.isArray(hierarchy) && hierarchy.length) heading = String(hierarchy[hierarchy.length - 1]);
    if (ov.cell) {
      // As the frozen source renders it; the page's own table (its waiting
      // words left out) when that render is not one block.
      const clean = rendered && (rendered.tagName === 'TABLE' ? rendered : rendered.querySelector('table'));
      const table = clean || getArticleAnchorById(state.article, anchorId);
      const cell = cellAt(table, ov.cell);
      if (!cell) return null;
      const text = cellSourceText(cell);
      const row = Array.from(cell.parentElement.children).map(cellSourceText).filter(Boolean).join(' ');
      const head = table.tHead && table.tHead.rows[0];
      const column = head && head !== cell.parentElement && head.children[ov.cell.col]
        ? cellSourceText(head.children[ov.cell.col])
        : '';
      return {
        body: wrapEditEnvelope(inner, ''),
        note: ov.note || '',
        anchor: withOccurrence({
          snippet: text || row || normalizeChangeMatchText(snippet),
          context: row,
          wholeBlock: false,
          heading,
          ...(column ? { column } : {}),
        }, anchorId),
      };
    }
    return {
      body: wrapEditEnvelope(inner, marker),
      note: ov.note || '',
      // An edit made on one of several blocks that read alike is that
      // block's: the count is what tells the agent which to change.
      anchor: withOccurrence({ snippet, context: '', wholeBlock: false, heading }, anchorId),
    };
  }

  // Handoff (Cmd+Enter): the document is never rewritten. Each pending edit ships
  // as a comment thread carrying its exact marks, keyed to the frozen block;
  // queued comments ride along. Preflight the runbook first (found: send with it;
  // missing: send-anyway ack or cancel), then hand off as one turn.
  // The runbook the pointer names is missing: the choice is made where the
  // send was clicked, in the card, with the composer's own buttons, not in
  // an alert. Have the agent clone agent-threads under ai/ (the setup guide's
  // step, as a prompt, goes to the composer and the card waits, polling once
  // a second, until the clone lands and the send goes ahead on its own), send
  // without the guide, or cancel and keep the draft. Asking for the clone is
  // asking for something that plays out in the terminal, so a full-size band
  // recedes then to show it: the one move a Send's path still makes.
  // Resolves to { runbook }, 'send', or 'cancel'. `clonePrompt` is the one
  // main sends for this checkout (its stable pointer, if it follows one).
  let runbookAsk = null; // the one on the page
  function askRunbookDecision(host, doc, clonePrompt) {
    return new Promise((resolve) => {
      // Sent with no composer in hand (a chord, the bar's Send): the viewer's
      // last composer is the one the user is in, and with none on screen the
      // strip sits under the last of what waits for the send, an edit first.
      // The last one on a page that is shown: the three columns show the
      // left page alone, and a strip under the right page's copy of a block
      // would wait where nobody sees it. One on the screen comes before one
      // that is scrolled off it, which the pages go to by its left copy.
      const onScreen = (el) => [state.primaryPane, state.secondaryPane]
        .some((pane) => pane && pane.contains(el) && elementIsShown(el, pane.getBoundingClientRect()));
      const lastShown = (selector) => {
        const all = state.shell ? Array.from(state.shell.querySelectorAll(selector)) : [];
        const laidOut = all.filter((el) => el.getClientRects().length);
        const left = (els) => els.filter((el) => state.primaryPane && state.primaryPane.contains(el));
        return laidOut.filter(onScreen).pop() || left(laidOut).pop() || laidOut.pop() || left(all).pop();
      };
      const composer = host && host.isConnected ? host : lastShown('.cu-composer');
      // A reply waiting in a folded thread has no row: then what is being read.
      let anchor = composer || lastShown('.md-pending-block') || lastShown(WAITING_AT_REST)
        || (state.article && Array.from(state.article.querySelectorAll('[data-md-anchor-id]')).find(onScreen));
      // What waits on a cell lies in the table, or behind its cell's mark:
      // the strip goes under the table.
      const cell = !composer && noteCell(anchor);
      if (cell) anchor = getArticleAnchorById(anchor.closest('.md-viewer-body'), cell.anchorId) || anchor;
      // Full screen shows one table: under a block that is not on screen the
      // choice would wait unseen, so there it sits under the table.
      if (state.tableFocus && !(anchor && anchor.getClientRects().length)) anchor = focusedTable();
      if (!anchor) {
        if (typeof showToast === 'function') showToast('agent-threads is not installed; the agent has no guide for this send', { variant: 'error' });
        resolve('cancel');
        return;
      }
      const notice = document.createElement('div');
      notice.className = 'md-runbook-notice';
      const text = document.createElement('div');
      text.className = 'md-runbook-text';
      const actions = document.createElement('div');
      actions.className = 'cu-actions';
      notice.append(text, actions);
      // One choice at a time: a Send pressed again asks here, and goes on
      // waiting for a clone that was already asked for.
      const asked = runbookAsk;
      if (asked) asked.finish('cancel');
      anchor.insertAdjacentElement('afterend', notice);
      // Under what waits, the strip is part of the page: the other page's copy
      // keeps its height clear, and the pages go to it.
      const other = composer ? null : pageCopyOf(anchor);
      const spacer = other && !fullViewState() ? document.createElement('div') : null;
      if (spacer) {
        spacer.className = 'md-runbook-notice-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        other.insertAdjacentElement('afterend', spacer);
      }
      const fitPages = () => {
        if (composer) return;
        if (spacer) spacer.style.height = `${notice.offsetHeight}px`;
        const above = Math.min(anchor.offsetHeight, 60) + 6; // what it is about, or its end
        if (state.columnFocus) {
          const box = notice.getBoundingClientRect();
          revealInFullView({ left: box.left, right: box.right, top: box.top - above, bottom: box.bottom, height: box.height + above });
        }
        if (fullViewState()) return;
        updateBottomSpacer();
        const top = getProjectedOffsetTop(notice);
        fitSpanOnPane(top - above, top + notice.offsetHeight, isInSecondaryPane(notice) ? 'right' : 'left');
      };
      // The composer's row gives way to the strip's (an inline display beats
      // the row's own flex, where the hidden attribute would not).
      const composerActions = anchor.querySelector('.cu-actions');
      const rowDisplay = composerActions ? composerActions.style.display : '';
      if (composerActions) composerActions.style.display = 'none';
      const fitReply = () => {
        if (!state.threadReply || state.threadReply.composer.root !== anchor) return;
        syncThreadReplyMirror();
        fitThreadReplyCard();
      };
      let polling = null;
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        if (polling) clearInterval(polling);
        if (runbookAsk === ask) runbookAsk = null;
        notice.remove();
        if (spacer) spacer.remove();
        if (!composer && !fullViewState()) syncSecondaryPane();
        if (composerActions) composerActions.style.display = rowDisplay;
        fitReply();
        resolve(value);
      };
      const render = (message, buttons, { link = null } = {}) => {
        text.textContent = message + (link ? ' ' : '');
        if (link) {
          // The setup guide's step this prompt asks the agent to take.
          const a = document.createElement('a');
          a.href = '#';
          a.textContent = link.label;
          a.addEventListener('click', (event) => {
            event.preventDefault();
            // The page takes this document's place, so the send is off, and
            // what was to be sent waits here (leaveDrafts).
            finish('cancel');
            openHelp(link.page);
          });
          text.appendChild(a);
        }
        actions.replaceChildren();
        for (const [label, primary, onClick, title] of buttons) {
          const b = document.createElement('button');
          b.className = 'cu-btn' + (primary ? ' cu-primary' : '');
          b.textContent = label;
          if (title) b.title = title;
          // Like the composer's buttons: the click must not blur the editor.
          b.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); });
          // A decision can remove its own button. Keep that click from
          // reaching the article as a click outside the reply card.
          b.onclick = (event) => { event.stopPropagation(); onClick(); };
          actions.appendChild(b);
        }
        fitReply();
        fitPages();
      };
      const token = state.openToken;
      const waitForClone = () => {
        ask.waiting = true;
        render('Waiting for the agent to clone it. The send goes ahead when it lands.', [
          ['Send anyway', false, () => finish('send')],
          ['Cancel', false, () => finish('cancel')],
        ]);
        band.recede();
        polling = setInterval(async () => {
          // The document was left, and what waited in it is kept there.
          if (state.openToken !== token) { finish('cancel'); return; }
          try {
            const pf = await preflightMarkdownRunbook({ docPath: doc });
            if (pf && pf.runbook) finish({ runbook: pf.runbook });
          } catch {}
        }, 1000);
      };
      const ask = { finish, waiting: false };
      runbookAsk = ask;
      if (asked && asked.waiting) { waitForClone(); return; }
      // The button carries the prompt it sends as its tooltip.
      render('agent-threads is not installed.', [
        ['Ask the agent to clone it into ai/', true, async () => {
          const r = typeof requestRunbookClone === 'function' ? await requestRunbookClone() : null;
          if (!r || !r.ok) {
            if (typeof showToast === 'function') showToast((r && r.error) || 'No active terminal process', { variant: 'error' });
            return;
          }
          waitForClone();
        }, clonePrompt],
        ['Send anyway', false, () => finish('send')],
        ['Cancel', false, () => finish('cancel')],
      ], { link: { label: 'setup', page: 'setupComponents' } });
    });
  }

  // The same element on the other of the spread's two pages, which hold the
  // document twice.
  function pageCopyOf(el) {
    const article = el.closest('.md-viewer-body');
    const other = article === state.article ? state.secondaryArticle : state.article;
    if (!article || !other) return null;
    const id = el.getAttribute('data-md-anchor-id');
    if (id) return getArticleAnchorById(other, id);
    const at = Array.from(article.querySelectorAll(WAITING_AT_REST)).indexOf(el);
    return at < 0 ? null : other.querySelectorAll(WAITING_AT_REST)[at] || null;
  }

  // New threads and standalone replies share the same choice before any send.
  // What a Send asks is asked in the document: one made from elsewhere, with the
  // document rolled up or its window behind Chrome, brings it into sight.
  function showToAsk() {
    if (terminalComments && terminalComments.asking) terminalComments.asking();
    if (band.isOpen()) return Promise.resolve();
    band.show();
    return new Promise((resolve) => setTimeout(resolve, SHOWN_MS));
  }
  async function prepareMarkdownSend(host, doc) {
    let allowMissingRunbook = false;
    if (typeof preflightMarkdownRunbook === 'function') {
      const pf = await preflightMarkdownRunbook({ docPath: doc });
      if (!pf || pf.canceled) return null;
      if (!pf.runbook) {
        await showToAsk();
        const choice = await askRunbookDecision(host, doc, pf.clonePrompt);
        if (choice === 'cancel') return null;
        allowMissingRunbook = choice === 'send';
      }
    }
    return { allowMissingRunbook };
  }

  // `reply` ({ threadId, body }) rides along when the Send was pressed in a
  // thread's reply. Every Send is a Send all: queued comments, edits, and the
  // reply drafts resting in their cards go out together, in one turn and one
  // pointer.
  async function sendEditBatch({ toPrompt = false, host = null, reply = null } = {}) {
    const doc = state.resolvedPath || state.filePath;
    if (!doc || typeof submitMarkdownThreads !== 'function') return false;
    const commentRecords = getPendingMarkdownCommentRecords();
    const overlayEntries = pendingEditEntries();
    const drafts = restingReplyDrafts({ except: reply ? reply.threadId : null });
    if (!overlayEntries.length && !commentRecords.length && !drafts.length && !reply) return false;
    try {
      const sendOptions = await prepareMarkdownSend(host, doc);
      if (!sendOptions) return false; // nothing sent, draft kept
      const { allowMissingRunbook } = sendOptions;
      // Writes still on their way bind each record to its draft first, so
      // the Send finishes that draft rather than adding another.
      await draftChain;
      // The frozen source is the anchor/heading truth; nothing is read back from
      // disk and nothing is written.
      const finalText = state.sourceText;
      const finalDoc = state.doc && Array.isArray(state.doc.anchors)
        ? state.doc
        : renderMarkdownDocument(finalText, markdownImageOptions({ path: doc }));
      // Each names its draft, when it is one already (syncDrafts).
      const editThreads = overlayEntries
        .map(([, ov]) => {
          const payload = buildEditThreadPayload(ov, finalDoc, finalText);
          return payload && { ref: ov, ...withUnseen(payload, unseenRepliesOn({ anchorId: ov.anchorId, cell: ov.cell }, ov.startedAt)) };
        })
        .filter(Boolean);
      const unplaced = state.unplacedDrafts.map((thread) => ({ ref: thread, threadId: thread.id, ...unplacedDraftPayload(thread) }));
      const unplacedEdits = unplaced.filter((d) => parseEditEnvelope(d.body)).length;
      const editCount = editThreads.length + unplacedEdits;
      const comments = commentRecords.map((record) => ({ ref: record, ...commentDraftPayload(record) }));
      const commentCount = comments.length + unplaced.length - unplacedEdits;
      const batch = [...editThreads, ...comments, ...unplaced];
      const threads = batch.map(({ ref, ...payload }) => ({ ...payload, threadId: payload.threadId || ref.threadId || '' }));
      const followUps = [...drafts, ...(reply ? [reply] : [])].map((f) => withUnseen(f, replyUnseen(f.threadId)));
      let sentWithTerminal = '';
      if (threads.length || followUps.length) {
        const batchKind = editCount && threads.length + followUps.length > editCount
          ? 'mixed'
          : (editCount ? 'edits' : 'comments');
        const result = await submitMarkdownThreads({ docPath: doc, threads, followUps, batchKind, allowMissingRunbook, toPrompt });
        if (!result || !result.success) {
          // Unsent, they stay drafts, under the ids the batch gave them.
          if (result && result.ids && state.draftCtx) bindDraftIds(state.draftCtx, batch, result.ids, 't');
          throw new Error((result && result.error) || 'Could not send the batch');
        }
        sentWithTerminal = result.sentWith || '';
        adoptThreadStore(result.data);
        // A Send leaves the band where it is: the user may be reading on
        // (viewer-band.js). To prompt is the user taking the terminal
        // instead: main's 'to-prompt' event rolls the band up.
        if (!toPrompt) sentFromViewer();
      }
      if (reply) state.threadReply = null; // its holder vanishes in the re-render
      for (const { threadId } of followUps) {
        state.replyDrafts.delete(threadId);
        state.replyStartedAt.delete(threadId);
        if (state.draftCtx) state.draftCtx.replyIds.delete(threadId);
      }
      // Sent, they are drafts no more.
      if (state.draftCtx) state.draftCtx.ids = new Set();
      state.unplacedDrafts = [];
      state.blockOverlays = new Map();
      closeActiveCard();
      clearQueuedMarkdownComments();
      clearActiveTarget();
      // A refresh the batch held is the agent's earlier work: it lands now,
      // with the Send, not a poll later as the agent's answer.
      if (state.pendingRefreshResult) state.pendingRefreshBeforeSend = true;
      if (!applyPendingMarkdownRefreshIfReady()) layoutSpread();
      if (typeof showToast === 'function') {
        const bits = [];
        if (editCount) bits.push(`${editCount} edit${editCount === 1 ? '' : 's'}`);
        if (commentCount) bits.push(`${commentCount} comment${commentCount === 1 ? '' : 's'}`);
        if (followUps.length) bits.push(followUps.length === 1 ? 'a reply' : `${followUps.length} replies`);
        if (sentWithTerminal) bits.push(sentWithTerminal); // the comments on the terminal
        showToast(`Sent ${bits.join(' and ')}`);
      }
      return true;
    } catch (error) {
      if (typeof showToast === 'function') {
        showToast(error && error.message ? error.message : 'Could not send edits');
      }
      return false;
    }
  }

  // --- Thread layer (sidecar store → inline cards/disclosure lines; the
  // contract is ~/agent-threads/contract.md) ---

  const THREAD_FLOW_SELECTOR = '.md-thread-card, .md-thread-resolved-line, .md-thread-waiting-line';
  // Resolved threads with no anchor left pile at the article end under one count.
  const ORPHAN_THREAD_KEY = '__orphan__';

  // Prose anchor resolution: the closest block containing the snippet,
  // told apart by its context, its heading and its count among blocks that
  // read alike (threadAnchorFits); the heading itself where the snippet is
  // gone; null = lost (the card settles at the document end, marked).
  // A heading anchor's snippet is its source line; rendered text never
  // carries the ATX marker, so matching strips it.
  function snippetMatchText(snippet) {
    return normalizeChangeMatchText(snippet).replace(/^#{1,6} /, '');
  }

  // The nearest heading block, matched exactly — the honest fallback for any
  // anchor whose primary target (snippet or image) is gone from the page.
  function resolveThreadHeadingTarget(article, headingText) {
    const heading = normalizeChangeMatchText(headingText);
    if (!heading || !article) return null;
    for (const el of article.querySelectorAll('h1[data-md-anchor-id],h2[data-md-anchor-id],h3[data-md-anchor-id],h4[data-md-anchor-id],h5[data-md-anchor-id],h6[data-md-anchor-id]')) {
      if (normalizeChangeMatchText(getRenderedText(el)) === heading) return el;
    }
    return null;
  }

  // A block's text as the document has it: struck words in, words waiting to
  // be added (the user's, pending or sent) left out.
  function blockSourceReading(el) {
    return normalizeChangeMatchText(getSearchableTextNodes(el, ON_SCREEN).nodes
      .filter(({ node }) => !node.parentElement.closest('ins.md-pending-ins, ins.md-sent-ins'))
      .map(({ node }) => node.nodeValue)
      .join(''));
  }

  // Does the block hold an anchor's snippet? As it reads on screen, or, where
  // an edit's marks stand in it, as the document has it: words waiting in a
  // row of a table must not hide the row from a thread anchored to it.
  function blockHoldsSnippet(el, snippet) {
    if (normalizeChangeMatchText(getRenderedText(el)).includes(snippet)) return true;
    return !!el.querySelector('ins.md-pending-ins, ins.md-sent-ins') && blockSourceReading(el).includes(snippet);
  }

  // How long a block reads in the document. Words waiting to be added to it
  // are not the document's yet, and must not tell it from a block like it.
  function blockReadingLength(el) {
    return el.querySelector('ins.md-pending-ins, ins.md-sent-ins')
      ? blockSourceReading(el).length
      : normalizeChangeMatchText(getRenderedText(el)).length;
  }

  // Does a heading block read as an anchor's `heading`? That is the
  // heading's text as its source line has it, markup and all
  // (getSectionHierarchyForTarget); an agent that repoints a thread may
  // give it as the page reads instead.
  function headingReadsAs(el, heading) {
    if (!el) return false;
    if (normalizeChangeMatchText(getRenderedText(el)) === heading) return true;
    const hierarchy = getSectionHierarchyForTarget(el);
    return hierarchy.length > 0 && normalizeChangeMatchText(hierarchy[hierarchy.length - 1]) === heading;
  }

  // The blocks an anchor's words fit, from the top of the article: those
  // that hold its snippet, of them those of its context, of them those under
  // its heading (each step only where it leaves some), and of those the ones
  // that read shortest, the closest fit. A block inside one that fits as
  // well (a quote's one paragraph) is not counted again. More than one is
  // left where blocks read alike, the same line under each of several
  // questions: the anchor's `occurrence` says which (resolveThreadTarget),
  // and is taken from this same list when the thread is sent
  // (withOccurrence). The heading used to be read only once the snippet was
  // gone from the page, and the first of such blocks had every thread made
  // on any of them (2026-12-10).
  function threadAnchorFits(article, anchor) {
    const snippet = snippetMatchText(anchor && anchor.snippet);
    if (!snippet || !article) return [];
    const under = new Map(); // block → the heading block it stands under
    let headingEl = null;
    let pool = [];
    for (const el of article.querySelectorAll('[data-md-anchor-id]')) {
      if (el.matches('h1,h2,h3,h4,h5,h6')) headingEl = el;
      if (!blockHoldsSnippet(el, snippet)) continue;
      pool.push(el);
      under.set(el, headingEl);
    }
    const narrow = (keep) => {
      if (pool.length < 2) return;
      const kept = pool.filter(keep);
      if (kept.length) pool = kept;
    };
    const context = normalizeChangeMatchText(anchor.context);
    if (context) {
      narrow((el) => {
        const text = normalizeChangeMatchText(getRenderedText(el));
        return text === context || text.includes(context) || context.includes(text);
      });
    }
    const heading = normalizeChangeMatchText(anchor.heading);
    if (heading) narrow((el) => headingReadsAs(under.get(el), heading));
    if (pool.length < 2) return pool;
    const lengths = new Map(pool.map((el) => [el, blockReadingLength(el)]));
    const least = Math.min(...lengths.values());
    const fits = [];
    for (const el of pool) {
      if (lengths.get(el) === least && !fits.some((outer) => outer.contains(el))) fits.push(el);
    }
    return fits;
  }

  // An anchor made on the block `anchorId`, with which of the blocks it
  // fits that block is, counted from one at the top: only where it fits
  // more than one, so most anchors carry no count.
  function withOccurrence(anchor, anchorId) {
    const target = getArticleAnchorById(state.article, anchorId);
    if (!target) return anchor;
    const fits = threadAnchorFits(state.article, anchor);
    if (fits.length < 2) return anchor;
    const at = fits.findIndex((el) => el === target || el.contains(target));
    return at < 0 ? anchor : { ...anchor, occurrence: at + 1 };
  }

  function resolveThreadTarget(article, thread) {
    const anchor = (thread && thread.anchor) || {};
    if (!article) return null;
    // Image anchor: the block has no text, so locate it by its <img>'s authored
    // src. If the image is gone, fall to the heading — never match the alt
    // (in `snippet`) against prose, since it's a label, not page text.
    if (anchor.src) {
      const want = String(anchor.src);
      for (const el of article.querySelectorAll('[data-md-anchor-id]')) {
        const img = el.querySelector('img[data-md-src]');
        if (img && img.getAttribute('data-md-src') === want) return el;
      }
      return resolveThreadHeadingTarget(article, anchor.heading);
    }
    if (!snippetMatchText(anchor.snippet)) return null;
    const fits = threadAnchorFits(article, anchor);
    if (fits.length) {
      // Several blocks that read alike: the anchor says which (`occurrence`).
      // One that names none, or one no longer there, has the first.
      const nth = Number(anchor.occurrence);
      return (Number.isInteger(nth) && fits[nth - 1]) || fits[0];
    }
    // Its words are gone: the agent rewrote the block, and repoints the
    // thread only once it has written. Until then the thread stays with the
    // block that took the words' place (rewriteSeatOf), rather than going up
    // to its heading, above the block and apart from the block's other
    // threads. A heading's own anchor has too few words to tell a rewrite by.
    if (!/^#{1,6} /.test(normalizeChangeMatchText(anchor.snippet))) {
      const seat = rewriteSeatOf(thread);
      const rewrite = seat && getArticleAnchorById(article, seat);
      if (rewrite) return rewrite;
    }
    return resolveThreadHeadingTarget(article, anchor.heading);
  }

  // The quoted text a thread anchors to, as live Ranges in `target` — the
  // readback of the selection highlight the draft wore while composing.
  // Selections only: a whole-block or image comment's card already sits under
  // the block it means. An edit thread anchors to its block, a locator rather
  // than a selection, so it gets no readback either — unless the agent has
  // since re-anchored it to the text it was about (a sentence inside the
  // block), which is a selection and reads back like one. (While the edit is
  // pending its marks show in place; this only matters once they are gone.)
  // The stored snippet and the DOM disagree on whitespace, so build the
  // normalized text with per-char offsets back into searchable space, then
  // map the hit to a Range. A miss (text changed since, heading fallback)
  // yields no readback.
  function createThreadAnchorRanges(target, thread) {
    const anchor = (thread && thread.anchor) || {};
    const first = (thread && thread.messages && thread.messages[0] && thread.messages[0].body) || '';
    if (!target || anchor.src || anchor.wholeBlock) return [];
    const snip = snippetMatchText(anchor.snippet);
    if (!snip) return [];
    if (parseEditEnvelope(first) && normalizeChangeMatchText(getRenderedText(target)) === snip) return [];
    const { text } = getSearchableTextNodes(target);
    // In a table the quote is looked for in its row, and in its cell when
    // the anchor names the column: the same words can sit in other cells.
    const scope = tableAnchorScope(target, anchor);
    const from = scope ? getTextOffsetWithin(target, scope, 0) : 0;
    const to = scope ? from + getSearchableTextNodes(scope).text.length : text.length;
    let norm = '';
    const offsets = []; // offsets[i] = searchable-space offset of norm[i]
    let prevSpace = true; // collapse runs + left-trim, matching normalizeChangeMatchText
    for (let i = from; i < to; i++) {
      if (/\s/.test(text[i])) {
        if (prevSpace) continue;
        norm += ' ';
        offsets.push(i);
        prevSpace = true;
      } else {
        norm += text[i];
        offsets.push(i);
        prevSpace = false;
      }
    }
    const index = norm.indexOf(snip);
    if (index < 0) return [];
    const range = createTextRangeWithin(target, offsets[index], offsets[index + snip.length - 1] + 1);
    return range ? [range] : [];
  }

  // The agent has answered the user's last word (contract.md): the thread is
  // history and folds into its block's count. A sent thread is the agent's
  // move, and renders, since it is still a turn in play.
  function isThreadResolved(thread) {
    return !!thread && threadIsAnswered(thread);
  }

  // The [Edit] envelope is the agent's wire format — never show it raw.
  // parseEditEnvelope / buildEnvelopeDiffNode moved to edit-marks.js.

  function isEditThread(thread) {
    const first = thread.messages && thread.messages[0];
    return !!(first && first.author === 'user' && parseEditEnvelope(first.body));
  }

  // Sent edits stay in place until the agent is done with them. It replies
  // as soon as it is ready, before its change if need be (contract.md), so
  // an edit first answered in the round under way keeps its marks while
  // the agent is still at work; one it declines clears when its turn ends.
  // The marks give way to the change itself as soon as it lands: they no
  // longer fit the block's text, and a block written after you sent the
  // edit gets no box over it either (editLandedIn). A write elsewhere in
  // the document leaves them. That completion survives a follow-up sending
  // the conversation back: its old suggestion must never cover the current
  // document again.
  function isUnconsumedEditThread(thread) {
    if (!isEditThread(thread)) return false;
    if (!threadHasBeenAnswered(thread)) return true;
    const first = thread.messages.find((m) => m && m.author === 'agent');
    const store = state.threadStore;
    const turn = store && Number.isFinite(store.turn) ? store.turn : 0;
    return first.turn === turn && agentWorking();
  }

  // Has the document been written, at `mtimeMs`, since the user sent this
  // edit? From then the page shows the document as written, not the
  // edit's marks or its box over it.
  function editLandedIn(thread, mtimeMs) {
    if (!Number.isFinite(mtimeMs)) return false;
    const msgs = Array.isArray(thread.messages) ? thread.messages : [];
    let sent = null;
    for (let i = msgs.length - 1; i >= 0 && !sent; i -= 1) {
      if ((msgs[i].author || 'user') === 'user') sent = msgs[i];
    }
    return !!sent && Number.isFinite(sent.ts) && mtimeMs > sent.ts;
  }

  // An open thread, awaiting the agent, rests as a line, and shows its full
  // card once opened by hand; a fresh answer stands as its card.
  function openThreadShowsCard(thread) {
    return openedByHand(thread) || answerShowsCard(thread);
  }

  function storeTurn() {
    const store = state.threadStore;
    return store && Number.isFinite(store.turn) ? store.turn : 0;
  }

  // What you open by hand to read, a thread's card or a block's history,
  // stays open through the round and folds at your next Send, as a fresh
  // answer does (answerIsFresh): the Send hands the work over, and what
  // you read for it is behind you. The store's turn tells it, so a Send
  // from another window on the document folds it too.
  function openedByHand(thread) {
    return state.expandedThreads.get(thread.id) >= storeTurn();
  }

  function historyUnfolded(key) {
    return state.resolvedExpanded.get(key) >= storeTurn();
  }

  // An answer in the latest round that you have not read: the agent's
  // latest reply carries the store's current turn, and either a send of
  // yours from this window moved the turn past where it stood when the
  // window first read the document, or the reply came after that read,
  // while you were here. The agent replies as soon as it is ready, before
  // its change if need be (contract.md), so the answer is what you came
  // back for: it keeps its card until your next Send, then folds into its
  // block's history, the rule a review's answers follow
  // (web-viewer-preload.js). An answer already there when the window first
  // read the document starts folded.
  function answerIsFresh(thread) {
    if (!isThreadResolved(thread)) return false;
    const store = state.threadStore;
    const turn = store && Number.isFinite(store.turn) ? store.turn : 0;
    const base = sessionBase.get(state.resolvedPath || state.filePath);
    if (!base) return false;
    const msgs = Array.isArray(thread.messages) ? thread.messages : [];
    const reply = msgs.slice().reverse().find((m) => m && m.author === 'agent');
    if (!reply || reply.turn !== turn) return false;
    return turn > base.turn || (Number.isFinite(reply.ts) && reply.ts > base.at);
  }

  // A fresh answer stands as its card unless you folded it by hand.
  function answerShowsCard(thread) {
    return answerIsFresh(thread) && !state.foldedFresh.has(thread.id);
  }

  // Open or fold one thread by hand. A row opens into its card.
  function setThreadCardOpen(thread, open) {
    if (open) {
      state.expandedThreads.set(thread.id, storeTurn());
      state.foldedFresh.delete(thread.id);
    } else {
      state.expandedThreads.delete(thread.id);
      if (answerIsFresh(thread)) state.foldedFresh.add(thread.id);
    }
  }

  // A Send moves no band, and ends its wait on the agent's earlier writes
  // (viewer-band.js). A doc refresh still held when it went out is the
  // agent's earlier work too, landing only now that the Send has released
  // what held it: it must not read as the agent's answer to this Send.
  function sentFromViewer() {
    band.userSent();
    if (state.pendingRefreshResult) state.pendingRefreshBeforeSend = true;
  }

  // The agent's marks on the store, per thread: its messages. Content
  // signatures also notice a corrected reply.
  function agentMarks(store) {
    const threads = store && Array.isArray(store.threads) ? store.threads : [];
    const marks = new Map();
    for (const t of threads) {
      const messages = (Array.isArray(t.messages) ? t.messages : []).filter((m) => m && m.author === 'agent');
      if (messages.length) marks.set(t.id, JSON.stringify(messages));
    }
    return marks;
  }

  // The agent wrote into the doc or its threads: the band comes up once the
  // agent is through, which is when no thread the user sent still waits on
  // it (viewer-band.js agentWrote). `target` resolves the element the write
  // went to; `replied` says the write answered a thread, the agent's last
  // word on it, which ends the round when none waits after it.
  function agentWrote(target, { replied = false } = {}) {
    if (typeof target === 'function') state.agentLandTargets.push(target);
    const threads = (state.threadStore && Array.isArray(state.threadStore.threads)) ? state.threadStore.threads : [];
    const waiting = threads.some(threadAwaitsAgent);
    band.agentWrote({ waiting, final: replied && !waiting });
  }

  // Out of a roll-up the user was in the terminal, so the spread also turns
  // to the highest place the agent's writes went to, once the reveal has laid
  // it out at full height. A band already up, split or full, is being read,
  // and stays on its page; the changes flash wherever they are.
  function landOnAgentContent(moved) {
    const targets = state.agentLandTargets;
    state.agentLandTargets = [];
    if (moved !== 'revealed' || !targets.length) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!band.isOpen() || state.activeTarget || state.activeCard) return;
      const highest = targets.map((target) => target()).filter(Boolean)
        .sort((a, b) => getElementTopInPrimaryArticle(a) - getElementTopInPrimaryArticle(b))[0];
      // Revealed into the column (resumeColumn), it comes to the middle of
      // the screen there.
      if (state.columnFocus && !state.tableFocus) { if (highest) centreInColumn(highest); return; }
      bringIntoSpread(highest);
    }));
  }

  // A block's resolved threads, newest first: the one you just finished is the
  // one you come back to, so it sits at the top, under the block, where its
  // card opens without a page turn. Newest by when the thread was opened (its
  // first message) — the store's order is that too, but a re-anchor rides a
  // later event, and moving a thread must not make it look recent.
  function sortThreadsNewestFirst(group) {
    const opened = (thread) => {
      const first = Array.isArray(thread.messages) && thread.messages[0];
      return first && Number.isFinite(first.ts) ? first.ts : 0;
    };
    return group.map((thread, index) => ({ thread, index }))
      .sort((a, b) => (opened(b.thread) - opened(a.thread)) || (b.index - a.index))
      .map((entry) => entry.thread);
  }

  // Open or fold a thread row, moving the state and the pixels together.
  //
  // A row's click never reaches handleArticleClick (the row stops propagation,
  // because the article's own click arms the block under it), so an armed block
  // would still be sitting in state.activeTarget with layoutSpread refusing to
  // rebuild — and the click read as dead. A click on a row IS the click
  // elsewhere that disarms a block, so say so here. Queued marks ride the
  // rebuild the way a committed edit does (relayoutThroughQueuedComments).
  //
  // A composer or an editing session still owns the DOM and outranks a fold, so
  // the render is left pending for the poll to flush rather than dropped: the
  // set and the page always converge, at worst one tick later.
  function applyThreadFold(mutate) {
    clearActiveTarget();
    collapseThreadReply(); // folding another thread is a click-away for an open reply
    mutate();
    if (state.activeCard || state.editing) state.threadRenderPending = true;
    else relayoutThroughQueuedComments();
  }

  // A card longer than the page is folded from whichever page of it is being
  // read, and the row it folds to sits where the card began, which can be a
  // page back. Folding turns the spread to the row; one already on show stays
  // where it is. An older card in a folded history folds into the count on
  // the history's first row, so that row is where it went.
  function bringThreadRowIntoSpread(thread) {
    if (!state.article) return;
    let row = state.article.querySelector(`[data-md-keep-key="${escapeSelectorValue(`thread:${thread.id}`)}"]`);
    if (!row) {
      const target = resolveThreadTarget(state.article, thread);
      const key = (target && getAnchorIdForTarget(target)) || ORPHAN_THREAD_KEY;
      row = state.article.querySelector(`.md-resolved-first[data-md-resolved-of="${escapeSelectorValue(key)}"]`);
    }
    if (row && !row.classList.contains('md-thread-card')) bringIntoSpread(row);
  }

  // The fold control, on the newest thread's row (line or card) in both
  // states. The row is always that thread's own — click opens it, the card
  // folds back on click — so the fold lives beside it, not on it: a gutter
  // caret, the one place a second control fits without spending a line, and
  // folded, the count of what is hidden as the line's tail, which unfolds too.
  // The caret exists exactly when there is something to fold. `older` are
  // the threads behind the newest: folding closes their cards too, so the
  // fold leaves the newest alone.
  function addResolvedFoldControl(el, key, expanded, hidden, older) {
    if (!el) return;
    const toggle = (event) => {
      event.preventDefault();
      event.stopPropagation();
      applyThreadFold(() => {
        if (!expanded) { state.resolvedExpanded.set(key, storeTurn()); return; }
        state.resolvedExpanded.delete(key);
        for (const thread of older) state.expandedThreads.delete(thread.id);
      });
    };
    const stop = (event) => { event.preventDefault(); event.stopPropagation(); };
    el.classList.add('md-resolved-first');
    el.dataset.mdResolvedOf = key;
    const caret = document.createElement('button');
    caret.type = 'button';
    caret.className = 'md-resolved-caret';
    caret.textContent = expanded ? '▾' : '▸';
    caret.title = expanded ? 'Fold' : `Show ${hidden} earlier`;
    caret.addEventListener('mousedown', stop);
    caret.addEventListener('click', toggle);
    el.appendChild(caret);
    if (expanded || !el.classList.contains('md-thread-resolved-line')) return;
    const more = document.createElement('span');
    more.className = 'md-resolved-more';
    more.textContent = `+${hidden} more`;
    more.title = caret.title;
    more.addEventListener('mousedown', stop);
    more.addEventListener('click', toggle);
    el.appendChild(more);
  }

  // One resolved thread, at rest behind the count: your opening ask and nothing
  // else. A thread always opens with your words, and your own prompt is what
  // reminds you what it was about — so it's the handle for finding the one you
  // want, rather than reading them all. An edit's first message is a diff, not
  // prose, so its marks stand in: they are still your words, never a synthesized
  // label. Click opens this one into its full card.
  // Your words lead — the hook you scan for — and the agent's reply fills the
  // tail. Shared by a resolved line and the folded count above it, so the same
  // thread reads identically wherever it surfaces.
  // A thread awaiting the agent rests as the row its queued draft did: it
  // says your latest words, what the agent is now at work on, so a
  // follow-up shows as the row it was sent from, and no reply to an
  // earlier ask trails it.
  function fillThreadHook(line, thread) {
    const msgs = Array.isArray(thread.messages) ? thread.messages : [];
    const first = (msgs[0] && msgs[0].body) || '';
    const isEdit = !!parseEditEnvelope(first);
    const awaits = threadAwaitsAgent(thread);
    const note = msgs.find((m, i) => i > 0 && m.author === 'user');
    // The agent's latest word: what the thread was answered with.
    const reply = awaits ? null : msgs.slice().reverse().find((m) => m.author === 'agent');
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    // ✎ marks an edit, so the list reads at a glance without opening anything.
    if (isEdit) {
      const glyph = document.createElement('span');
      glyph.className = 'md-anno-edit';
      glyph.textContent = '✎';
      line.append(glyph);
    }
    const text = document.createElement('span');
    text.className = 'md-anno-text';
    // Your own words lead — they are the hook you scan for. A comment's prompt,
    // or an edit's note; an edit without a note has no prose of yours (its first
    // message is a diff), so the agent's reply carries the line alone. Until
    // that reply comes, the line shows the words the edit changed.
    const mine = awaits ? yourLatestWords(thread) : isEdit ? (note ? note.body : '') : first;
    if (mine) text.append(document.createTextNode(clean(mine)));
    // The row is full width either way, so spend its tail on the agent's reply
    // instead of whitespace: the answer costs no extra height, truncates with an
    // ellipsis when long, and your hook still reads first. Label it — unlabeled
    // always means you.
    if (reply) {
      const who = document.createElement('span');
      // Needs a gap only when your prose runs into it. It can't be a
      // :first-child rule — the text before it is a text node, so the label is
      // still the first ELEMENT and the selector would never match.
      who.className = `md-anno-who${mine ? ' md-anno-who--after' : ''}`;
      who.textContent = 'agent';
      text.append(who);
      // A reply whose matter is in the terminal may have no words here: the
      // line says where, and that it is still coming while it is
      // (buildViaTerminal).
      const where = () => (viaTerminalToCome(thread, reply, threadRefNumber(thread.ref)) ? 'coming in the terminal' : 'in the terminal');
      const said = clean(reply.body) || (reply.via === 'terminal' ? where() : '');
      text.append(document.createTextNode(said));
      text.setAttribute('data-md-message-index', msgs.indexOf(reply));
    }
    if (!text.textContent) {
      // Never the raw message: `[Edit]` and the passage from its first word,
      // which for a table is its first cells whichever cell was edited.
      const parsed = isEdit ? parseEditEnvelope(first) : null;
      const change = parsed && !parsed.lead ? buildEnvelopeChangeNode(parsed) : null;
      if (change && change.textContent.trim()) text.append(change);
      else text.textContent = clean(first);
    }
    line.append(text);
  }

  // A hard line break, in any block — Shift+Enter while editing, or Enter as
  // the first key on a clicked block. Typed text normalizes whitespace to
  // single spaces; a deliberate break keeps a real "\n" inside an insertion
  // mark, so the envelope hands the agent the break exactly where it was made.
  // In a <pre> the "\n" shows as-is (whitespace is honest there). In prose it
  // rides a dedicated break atom (ins.md-pending-break) whose own pre-wrap
  // renders the break while the block stays collapsed, with a pilcrow making
  // it visible and struck-able. What the new line BECOMES in markdown source
  // (heading, paragraph, list item, continuation) is the agent's call — the
  // break's position is the user's, its form is not (md/user-intent.md).
  // insertLineBreakInBlock moved to edit-marks.js.

  function isCodeSurface(el) {
    return !!(el && el.closest && el.closest('pre'));
  }

  function buildResolvedThreadLine(thread) {
    const line = document.createElement('div');
    line.className = 'md-thread-resolved-line';
    fillThreadHook(line, thread);
    line.title = 'Click to open';
    line.addEventListener('mousedown', (event) => event.stopPropagation());
    line.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      applyThreadFold(() => setThreadCardOpen(thread, true));
    });
    return line;
  }

  // A sent thread awaiting the agent rests as the same one-line row a
  // queued draft collapses to, rather than restating words you just wrote.
  // Click reads it back (opens the full card; the card folds again on click).
  // The working pulse rides this row while the agent runs.
  function buildWaitingThreadLine(thread) {
    const line = document.createElement('div');
    line.className = 'md-thread-waiting-line';
    fillThreadHook(line, thread);
    line.title = 'Waiting for the agent — click to open';
    line.addEventListener('mousedown', (event) => event.stopPropagation());
    line.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      applyThreadFold(() => setThreadCardOpen(thread, true));
    });
    return line;
  }

  // A sent cell edit's row says which cell it waits on, as the row it rested
  // in before the Send did: several wait under one table.
  function nameRowCell(row, table, cell) {
    const text = row && row.classList.contains('md-thread-waiting-line') ? row.querySelector('.md-anno-text') : null;
    const where = text && cell !== table ? cellLabel(table, cellIndexOf(table, cell)) : '';
    if (!where) return row;
    const label = document.createElement('span');
    label.className = 'md-anno-cell';
    label.textContent = where;
    text.before(label);
    return row;
  }

  // A thread in play's flow element: one asking you renders the full card (it is
  // the worklist, so it never folds on its own, only by hand), and so does the
  // agent's explanation ahead of its edit; awaiting the agent otherwise rests
  // as a one-line row until clicked open.
  function buildOpenThreadElement(thread, lost, opts) {
    if (openThreadShowsCard(thread)) return buildThreadCard(thread, lost, opts);
    return buildWaitingThreadLine(thread);
  }

  // The text a thread's card weighs its messages' quotes against
  // (thread-quote.js): the block it sits under, or in a table the row or
  // cell its anchor names, while that block holds its words or took their
  // place (rewriteSeatOf). '' when it stands under its heading for want of
  // either, or has no place on the page.
  function threadTextNow(target, thread) {
    const anchor = (thread && thread.anchor) || {};
    if (!target || anchor.src || !(thread.messages || []).some((m) => m && m.quote)) return '';
    const snip = snippetMatchText(anchor.snippet);
    const holds = !!snip && blockHoldsSnippet(target, snip);
    if (!holds && getAnchorIdForTarget(target) !== rewriteSeatOf(thread)) return '';
    const el = tableAnchorScope(target, anchor) || target;
    return el.querySelector('ins.md-pending-ins, ins.md-sent-ins')
      ? blockSourceReading(el)
      : normalizeChangeMatchText(getRenderedText(el));
  }

  // A message's quote above it, the words gone since struck. Past three
  // lines it ends in an ellipsis, and a click opens it whole or closes it
  // again; a click on one that fits folds the card, as anywhere on it.
  function buildThreadQuote(thread, index, quote, now) {
    const el = document.createElement('div');
    el.className = 'md-thread-quote';
    const key = `${thread.id}:${index}`;
    if (state.openQuotes.has(key)) el.classList.add('open');
    for (const run of quoteRuns(quote, now)) {
      const part = document.createElement(run.gone ? 'del' : 'span');
      part.textContent = run.text;
      el.append(part);
    }
    el.addEventListener('click', (event) => {
      const open = el.classList.contains('open');
      if (!open && el.scrollHeight <= el.clientHeight + 1) return;
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) return;
      event.preventDefault();
      event.stopPropagation();
      applyThreadFold(() => {
        if (open) state.openQuotes.delete(key);
        else state.openQuotes.add(key);
      });
    });
    return el;
  }

  function buildThreadCard(thread, lost, { skipEnvelope = false, now = '' } = {}) {
    const card = document.createElement('div');
    // Grey either way: a thread awaiting the agent needs nothing from the
    // user, and an answered one is history (its class keeps the old name).
    card.className = `md-thread-card ${isThreadResolved(thread) ? 'resolved' : 'waiting'}`;
    card.addEventListener('mousedown', (event) => event.stopPropagation());
    card.addEventListener('dblclick', (event) => event.stopPropagation());
    // Every card folds to its resting row on a click anywhere on it: a waiting
    // or answered card is the read-back state of that row, and folding it is
    // the only way past one longer than the page. Guarded: buttons and the
    // reply composer keep their clicks, and a text-selection drag is reading,
    // not folding.
    card.addEventListener('click', (event) => {
      if (event.target.closest && event.target.closest('button, .md-thread-reply')) return;
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) return;
      if (state.threadReply && state.threadReply.threadId === thread.id) return;
      event.preventDefault();
      event.stopPropagation();
      applyThreadFold(() => setThreadCardOpen(thread, false));
      bringThreadRowIntoSpread(thread);
    });

    // No title (the first message IS the title), no state pill (the thread's
    // state is who spoke last, which its messages show), and no fold control:
    // the card's own surface folds it (above). The head exists only to carry
    // a lost-anchor warning.
    if (lost) {
      const head = document.createElement('div');
      head.className = 'md-thread-head';
      const note = document.createElement('span');
      note.className = 'md-thread-pill lost';
      note.textContent = 'quoted text no longer on the page';
      head.appendChild(note);
      card.appendChild(head);
    }

    // Your words are the default: a thread always opens with them (you comment or
    // edit; the agent only appends), so an unlabeled line is yours. Mark only the
    // agent, and mark every one of its messages — per message, not per run, so a
    // reply of yours after the agent needs no "you" to break the run.
    const msgs = thread.messages || [];
    // What a message of yours was about, where the passage has changed since
    // (thread-quote.js). An edit's own before and after says it for the edit.
    const quotes = quotesToShow(msgs, now, {
      skip: isEditThread(thread) ? new Set([0]) : null,
      as: snippetMatchText,
    });
    for (let i = 0; i < msgs.length; i++) {
      // skipEnvelope: this thread's block is sealed above, showing these very
      // marks in place — re-rendering the [Edit] as a diff here would say it twice.
      if (skipEnvelope && i === 0) continue;
      const msg = msgs[i];
      const row = document.createElement('div');
      row.className = 'md-thread-msg';
      row.setAttribute('data-md-message-index', i);
      if (quotes.has(i)) row.appendChild(buildThreadQuote(thread, i, quotes.get(i), now));
      if (msg.author === 'agent') {
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = 'agent';
        row.appendChild(who);
      }
      const parsed = msg.author === 'user' ? parseEditEnvelope(msg.body) : null;
      if (parsed) {
        if (parsed.lead) {
          const lead = document.createElement('span');
          lead.textContent = parsed.lead;
          row.appendChild(lead);
        }
        row.appendChild(buildEnvelopeDiffNode(parsed));
      } else {
        if (msg.body || msg.via !== 'terminal') {
          const body = document.createElement('span');
          body.textContent = msg.body || '';
          row.appendChild(body);
        }
        if (msg.via === 'terminal') {
          if (msg.body) row.appendChild(document.createTextNode(' '));
          row.appendChild(buildViaTerminal(thread, msg));
        }
      }
      card.appendChild(row);
    }

    card.appendChild(buildThreadFoot(card, thread));
    return card;
  }

  // The agent's message that it has taken a thread to the terminal (an
  // event with `via`, agent-journal.js): the question, the options and the
  // back and forth are there, and are not said again here. The row is the
  // way to that passage, found by the thread's reference (thread-ref.js)
  // in what the terminal still holds. From the pages the column opens on
  // the thread for it, the terminal beside it (toColumns). A thread with
  // no number, or a page with no terminal, has the words alone.
  //
  // The agent writes this message before it prints what it says there, or
  // after: the order is its own. Until the thread's reference has reached
  // the terminal the row says the passage is coming and leads nowhere; from
  // then it is the way there (agent-journal.js, passageToCome, from what
  // the window knows of its terminal: renderer.js, terminalPassages). The
  // thread layer is drawn again when that changes (terminalPassagesChanged).
  // (2026-12-10: a row that showed at once was told, when pressed, that the
  // reference was not in the terminal's output, for the best part of a
  // minute before the passage came.)
  function viaTerminalToCome(thread, msg, number) {
    if (!terminalRefs || typeof terminalRefs.passages !== 'function') return false;
    let known = null;
    try { known = terminalRefs.passages(); } catch {}
    if (!known) return false;
    const arrivedAt = (known.arrived && known.arrived[number]) || 0;
    return passageToCome(thread, msg, { workingSince: known.workingSince, arrivedAt });
  }
  function buildViaTerminal(thread, msg) {
    const number = threadRefNumber(thread.ref);
    const can = !!number && !!terminalRefs && typeof terminalRefs.reveal === 'function';
    const coming = can && viaTerminalToCome(thread, msg, number);
    const el = document.createElement(can && !coming ? 'button' : 'span');
    el.className = 'md-thread-via';
    if (coming) {
      el.classList.add('md-thread-via-coming');
      el.textContent = 'Coming in the terminal';
      el.title = `${threadRefText(number)} is not in the terminal yet`;
      // A press where the way will be is not one on the card, which folds.
      el.addEventListener('mousedown', (event) => event.stopPropagation());
      el.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); });
      return el;
    }
    el.textContent = 'In the terminal';
    if (!can) return el;
    el.type = 'button';
    el.title = `Show ${threadRefText(number)} in the terminal`;
    el.addEventListener('mousedown', (event) => event.stopPropagation());
    el.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const toColumns = () => {
        if (fullViewState()) return false;
        showThread(thread.id);
        return !!state.columnFocus;
      };
      let found = false;
      try { found = !!terminalRefs.reveal(number, { toColumns }); } catch {}
      if (!found) showToast(`${threadRefText(number)} is not in the terminal's output`);
    });
    return el;
  }

  // A thread's reference was pressed in the terminal (renderer.js,
  // openThreadRef): its card opens and comes to the middle of the column,
  // which is where the terminal is beside it. The keyboard stays where it
  // is with keepKeyboard: the press was in a conversation there.
  function showThread(threadId, { keepKeyboard = false } = {}) {
    const threads = (state.threadStore && Array.isArray(state.threadStore.threads)) ? state.threadStore.threads : [];
    const thread = threads.find((t) => t && t.id === threadId);
    if (!thread || !state.article || !band.isOpen()) return false;
    const target = resolveThreadTarget(state.article, thread);
    if (!fullViewState()) enterColumnFocus(target, { keepKeyboard });
    // An open card shows in a folded history too, so showing one leaves the
    // rest of its block's history as it was.
    applyThreadFold(() => setThreadCardOpen(thread, true));
    const row = state.article.querySelector(`[data-md-keep-key="${escapeSelectorValue(`thread:${thread.id}`)}"]`);
    const at = (row && row.getClientRects().length ? row : null) || resolveThreadTarget(state.article, thread);
    if (!at) return true;
    const pane = state.primaryPane;
    const vp = viewportRectOf(pane);
    const rect = at.getBoundingClientRect();
    if (state.columnFocus && !state.tableFocus && vp) {
      state.columnFocus.hold = null;
      pane.scrollTop += rect.top - vp.top - Math.max(COLUMN_HEAD, (pane.clientHeight - rect.height) / 2);
    } else if (state.tableFocus) {
      revealInFullView(rect);
    } else {
      bringIntoSpread(at);
    }
    if (row) {
      row.classList.remove('md-thread-shown');
      void row.offsetWidth; // the same row shown twice is marked twice
    }
    clearTimeout(state.shownThread && state.shownThread.timer);
    state.shownThread = {
      id: thread.id,
      timer: setTimeout(() => {
        state.shownThread = null;
        for (const el of document.querySelectorAll('.md-thread-shown')) el.classList.remove('md-thread-shown');
      }, THREAD_SHOWN_MS),
    };
    markShownThread();
    return true;
  }

  // The thread shown from its reference is marked for a moment. Its row is
  // built again by every render of the threads (the band coming up is one),
  // so the mark is the render's to put back.
  const THREAD_SHOWN_MS = 1700;
  function markShownThread() {
    const shown = state.shownThread;
    if (!shown || !state.article) return;
    const row = state.article.querySelector(`[data-md-keep-key="${escapeSelectorValue(`thread:${shown.id}`)}"]`);
    if (row) row.classList.add('md-thread-shown');
  }

  // The document a reference names, and the thread in it: this one when it
  // is the one open (rolled up, it comes back up), or it is opened.
  async function showThreadAt({ filePath, threadId, keepKeyboard = true } = {}) {
    const here = isOpen() && !!state.doc && (state.filePath === filePath || state.resolvedPath === filePath);
    if (!here) return open({ filePath, thread: threadId, keepKeyboard });
    if (!band.isOpen()) {
      state.showKeepsKeyboard = keepKeyboard;
      try { band.show(); } finally { state.showKeepsKeyboard = false; }
    }
    if (showThread(threadId, { keepKeyboard })) return true;
    showToast('That comment is no longer with this document');
    return false;
  }

  // The card's foot: the Reply button, or — when a reply was typed and clicked
  // away — its draft resting as a row (click reopens the composer). While the
  // composer is open the foot is the button row, as before.
  function buildThreadFoot(card, thread, { composing = false } = {}) {
    const draft = composing ? '' : (state.replyDrafts.get(thread.id) || '');
    if (draft) {
      const row = document.createElement('div');
      row.className = 'md-thread-draft-mark md-thread-foot';
      const text = document.createElement('span');
      text.className = 'md-anno-text';
      text.textContent = draft.split('\n')[0].replace(/\s+/g, ' ').trim();
      row.append(text);
      row.title = `${draft} — click to continue the reply`;
      row.addEventListener('mousedown', (event) => event.stopPropagation());
      row.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openThreadReply(card, thread);
      });
      row.addEventListener('dblclick', (event) => event.stopPropagation());
      return row;
    }
    const actions = document.createElement('div');
    actions.className = 'md-thread-actions md-thread-foot';
    const reply = document.createElement('button');
    reply.type = 'button';
    reply.textContent = 'Reply';
    reply.addEventListener('click', (event) => {
      event.stopPropagation();
      openThreadReply(card, thread);
    });
    actions.append(reply);
    return actions;
  }

  function refreshThreadFoot(card, thread, opts) {
    if (!card) return;
    const foot = card.querySelector(':scope > .md-thread-foot');
    const next = buildThreadFoot(card, thread, opts);
    if (foot) foot.replaceWith(next);
    else card.appendChild(next);
  }

  // A sent-but-unconsumed edit, rendered in place of its block: the same
  // diff visual as pending, in the sent tint, with the note (when present)
  // riding underneath. No actions — the turn is over; a follow-up happens
  // through the thread once the agent replies.
  function buildSentDiffElement(thread) {
    const box = document.createElement('div');
    box.className = 'md-pending-diff sent md-thread-card-flow';
    box.addEventListener('mousedown', (event) => event.stopPropagation());
    box.addEventListener('click', (event) => event.stopPropagation());
    const parsed = parseEditEnvelope(thread.messages[0].body);
    if (parsed && parsed.lead) {
      const lead = document.createElement('div');
      lead.className = 'md-pending-diff-note';
      lead.textContent = parsed.lead;
      box.appendChild(lead);
    }
    if (parsed) box.appendChild(buildEnvelopeDiffNode(parsed));
    const note = (thread.messages || []).find((m, i) => i > 0 && m.author === 'user');
    if (note) {
      const noteRow = document.createElement('div');
      noteRow.className = 'md-pending-diff-note';
      noteRow.textContent = note.body || '';
      box.appendChild(noteRow);
    }
    return box;
  }

  // Threads render in BOTH spread pages (identical DOM keeps the duplicated
  // articles' heights aligned, so no counterpart placeholders are needed).
  // Runs after every doc re-render (layoutSpread) and on store changes.
  //
  // A card clipped at a page edge is deliberately NOT scrolled into view,
  // tempting as that is: this runs on every store refresh, so the page would
  // jump whenever the agent replied anywhere. Its full text is a flip away.
  // A rare cosmetic clip beats constant scroll-jank. If you came here to
  // "fix" a clipped card, that is the trade you'd make.
  function renderThreadLayer(sync = true) {
    if (!state.article) return;
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article) continue;
      for (const el of article.querySelectorAll(`${THREAD_FLOW_SELECTOR}, .md-keep-spacer, .md-draft-unplaced`)) el.remove();
      for (const el of article.querySelectorAll('.md-sealed')) el.classList.remove('md-sealed');
      for (const el of article.querySelectorAll('.md-cell-sent')) {
        el.classList.remove('md-cell-sent', 'md-await-agent');
        delete el.dataset.mdSentSays;
      }
    }
    const store = state.threadStore;
    const threads = store && Array.isArray(store.threads) ? store.threads : [];
    const resolvedByBlock = new Map(); // block key → { target, threads[] }, per pane
    const anchorRanges = []; // quoted-text readback for every card on show, both panes
    if (threads.length) {
      for (const article of [state.article, state.secondaryArticle]) {
        if (!article) continue;
        for (const thread of threads) {
          if (!thread || !thread.id) continue;
          const target = resolveThreadTarget(article, thread);
          const snip = snippetMatchText(thread.anchor && thread.anchor.snippet);
          const exactTarget = !!(target && snip && blockHoldsSnippet(target, snip));
          // A sent edit stays visible in place until the agent's change lands
          // (editLandedIn); then the block shows the document as written and
          // the thread renders as any open thread below.
          const landed = editLandedIn(thread, state.fileMtimeMs);
          if (exactTarget && isUnconsumedEditThread(thread)) {
            // The sent edit stays visible in place until consumed. Decorated
            // rendered text when the mapping is exact; the source box for
            // structural hunks and conflict leads (the doc doesn't hold the
            // edit). Only a true snippet match may be touched — a heading
            // fallback is a locator, and replacing it would eat the heading.
            const parsed = parseEditEnvelope(thread.messages[0].body);
            // A table's edit is one cell's (its anchor names the row): its
            // marks go back in that cell and the seal is the cell's, so the
            // table's other cells stay open to edits.
            const scope = tableAnchorScope(target, thread.anchor);
            const marked = parsed && parsed.kind === 'merged' && !parsed.lead;
            const sealed = !marked ? null
              : scope ? decorateSentCell(scope, parsed.segments)
                : (decorateMergedIntoBlock(target, parsed.segments, 'sent') ? target : null);
            if (sealed) {
              // Sealed: the block's own (grey) border is the whole signal — no
              // "awaiting agent" chip. Grey because a sent edit needs nothing from
              // the user; amber is reserved for threads that do.
              sealed.classList.add('md-sealed');
              markSentCell(sealed, thread);
              // Awaiting the agent: the seal alone represents the edit. A note is
              // your words on a sent, waiting thread — the same situation as a
              // waiting comment, so it rests as the same bordered row (click reads
              // the thread back; the card folds again on click). The row and the
              // seal pulse together while the agent works. Even without a note,
              // the row gives access to Reply.
              sealed.classList.add('md-await-agent');
              insertCommentFlowElementAfterTarget(target, stampThreadCell(
                stampKeepKey(nameRowCell(buildOpenThreadElement(thread, false, { skipEnvelope: true, now: threadTextNow(target, thread) }), target, sealed), `thread:${thread.id}`),
                thread, target, sealed));
              continue;
            }
            // Marks can't sit in the live text (structural hunk / conflict lead),
            // so the source box stands in for the block. It shows the envelope and
            // the note but never the agent's reply — so when the agent is blocked,
            // its question still has to render, or the ask would be invisible.
            // Once the agent's change has landed, the marks no longer fit
            // because the block holds the change itself: no box over it. Nor
            // over a table for one cell's edit: its thread shows under the
            // table as any open thread does, the edit in its card.
            if (!landed && !scope) {
              const box = buildSentDiffElement(thread);
              target.replaceWith(box);
              if (!(thread.messages || []).some((m) => m.author === 'agent')) {
                box.classList.add('md-await-agent'); // awaiting — pulse like a waiting comment
              }
              box.insertAdjacentElement('afterend',
                stampKeepKey(buildOpenThreadElement(thread, false, { skipEnvelope: true, now: threadTextNow(target, thread) }), `thread:${thread.id}`));
              continue;
            }
          }
          // Threads awaiting the agent rest as a line, and a fresh answer
          // stands as its card (answerIsFresh). Other answered ones are held
          // back and emitted below, grouped per block.
          const answered = isThreadResolved(thread);
          if (answered && !answerShowsCard(thread)) {
            const key = (target && getAnchorIdForTarget(target)) || ORPHAN_THREAD_KEY;
            if (!resolvedByBlock.has(key)) resolvedByBlock.set(key, { target, threads: [] });
            resolvedByBlock.get(key).threads.push(thread);
            continue;
          }
          // Sent again: a fold by hand was of the answer before.
          if (!answered) state.foldedFresh.delete(thread.id);
          // In a table, the cell a sent thread is about wears the sent mark,
          // and the thread opens under that cell's row.
          const about = target ? threadCellIn(target, thread) : null;
          if (target && !answered) markSentCell(about, thread, true);
          const el = stampThreadCell(stampKeepKey(buildOpenThreadElement(thread, !target, { now: threadTextNow(target, thread) }), `thread:${thread.id}`),
            thread, target, about);
          // Card-on-show is buildOpenThreadElement's own condition: the
          // readback highlight exists exactly when a full card does.
          if (target && openThreadShowsCard(thread)) {
            anchorRanges.push(...createThreadAnchorRanges(target, thread));
          }
          if (target) insertCommentFlowElementAfterTarget(target, el);
          else article.appendChild(el);
        }
        // A block's resolved history, newest first. Folded, only the newest
        // shows — a line per thread (your opening ask) when unfolded — and the
        // full card only for the ones you open. The newest is the same row in
        // both states, so folding never moves it and its card opens without
        // unfolding the rest. An older thread's card open in a folded history
        // (one shown from its reference) shows in its place there, and folds
        // back into the count: showing one thread unfolds no others.
        for (const [key, { target, threads: group }] of resolvedByBlock) {
          const ordered = sortThreadsNewestFirst(group);
          // A lone resolved thread has no fold to manage: its row IS the
          // thread line — click opens the card, the card folds on click.
          const single = ordered.length === 1;
          const expanded = single || historyUnfolded(key);
          const put = (el) => {
            if (target) insertCommentFlowElementAfterTarget(target, el);
            else article.appendChild(el);
          };
          const shown = expanded ? ordered
            : ordered.filter((thread, i) => i === 0 || openedByHand(thread));
          const rows = shown.map((thread) => {
            if (!openedByHand(thread)) {
              return stampKeepKey(buildResolvedThreadLine(thread), `thread:${thread.id}`);
            }
            if (target) anchorRanges.push(...createThreadAnchorRanges(target, thread));
            return stampKeepKey(buildThreadCard(thread, !target, { now: threadTextNow(target, thread) }), `thread:${thread.id}`);
          });
          for (const row of rows) row.classList.add('md-resolved-item');
          // Every older card open shows them all: that is unfolded too.
          const unfolded = shown.length === ordered.length;
          if (!single) addResolvedFoldControl(rows[0], key, unfolded, ordered.length - shown.length, ordered.slice(1));
          for (const row of rows) put(row);
        }
        resolvedByBlock.clear();
      }
    }
    // Drafts whose text is gone wait under the block that took its place
    // (rewriteSeatOf), or at the end, after every thread.
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article) continue;
      for (const thread of state.unplacedDrafts) {
        const seat = rewriteSeatOf(thread);
        const target = seat && getArticleAnchorById(article, seat);
        const row = buildUnplacedDraftRow(thread);
        if (target) insertCommentFlowElementAfterTarget(target, row);
        else article.appendChild(row);
      }
    }
    // The readback rides the same render that shows the cards: open cards mark
    // their quoted text in the doc, everything else clears the mark.
    if (canUseSelectionHighlights()) {
      try {
        if (anchorRanges.length) window.CSS.highlights.set('md-thread-anchor', new window.Highlight(...anchorRanges));
        else window.CSS.highlights.delete('md-thread-anchor');
      } catch { /* decoration only — never block the thread render */ }
    }
    markShownThread(); // a thread shown from its reference, while its mark lasts
    // Blanks above the page top come back exactly as they were, so the
    // top-preserving relayout around this render sees the top line unmoved;
    // everything from the page top down re-seats in syncSecondaryPane.
    restoreKeepSpacers();
    updateBottomSpacer();
    syncWaitingCellMarks(); // the sent cells say their words beside the queued ones
    if (sync) syncSecondaryPane();
  }

  // A table cell a sent thread waits on: the queued mark's gray twin
  // (syncWaitingCellMarks), which says your latest words of the thread, as
  // its row does. `awaiting` lets it breathe while the agent works.
  function markSentCell(cell, thread, awaiting = false) {
    if (!cell || !/^T[DH]$/.test(cell.tagName)) return;
    cell.classList.add('md-cell-sent');
    if (awaiting) cell.classList.add('md-await-agent');
    const words = yourLatestWords(thread).trim();
    if (words) cell.dataset.mdSentSays = cell.dataset.mdSentSays ? `${cell.dataset.mdSentSays}\n${words}` : words;
  }

  // Your latest words on a thread: a follow-up's, else the comment, or the
  // edit's note. An edit's envelope is its marks, not words: without a note
  // it has none.
  function yourLatestWords(thread) {
    const msgs = Array.isArray(thread.messages) ? thread.messages : [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m || (m.author || 'user') !== 'user') continue;
      return i === 0 && parseEditEnvelope(m.body) ? '' : String(m.body || '');
    }
    return '';
  }

  // Reply composer exits, in the comment bubble's grammar:
  //  • click-away COLLAPSES — what was typed rests in the card as a draft row
  //    (empty = nothing kept), so a stray click never loses a reply;
  //  • Escape RETREATS — the session's typing is dropped; an earlier draft
  //    survives as its row;
  //  • Discard DESTROYS — draft and all.
  // Send clears the draft with its re-render. The collapse rebuilds the card's
  // foot in place (both copies) rather than re-rendering the layer, so the
  // click that caused it still finds its block in the DOM and acts.
  function removeThreadReplyDom() {
    const reply = state.threadReply;
    if (!reply) return null;
    state.threadReply = null;
    try { reply.root.remove(); } catch {}
    try { if (reply.mirror) reply.mirror.remove(); } catch {}
    return reply;
  }

  function collapseThreadReply() {
    const reply = state.threadReply;
    if (!reply) return;
    const text = reply.composer.textarea.value;
    if (text.trim()) state.replyDrafts.set(reply.threadId, text);
    else state.replyDrafts.delete(reply.threadId);
    syncDrafts();
    preserveSpreadTopAcross(() => {
      removeThreadReplyDom();
      refreshThreadFoot(reply.card, reply.thread);
      refreshThreadFoot(counterpartKeepBox(reply.card), reply.thread);
    });
    syncSecondaryPane(); // the card re-seats now that it is no longer the fitted one
  }

  function closeThreadReply({ render = true, discard = false } = {}) {
    const reply = state.threadReply;
    if (!reply) return;
    if (discard) state.replyDrafts.delete(reply.threadId);
    removeThreadReplyDom();
    if (discard) syncDrafts();
    if (render) scheduleThreadLayerRender();
  }

  // The composer grows the card in ONE article copy; the other copy's card
  // carries a blank of the same height so the two copies stay the same
  // height and the facing page keeps lining up. Then the card is fitted onto
  // its page by scroll (the comment bubble's precedent), never left cut by the
  // page bottom or thrown onto the next page by the keep-together seating.
  function syncThreadReplyMirror() {
    const reply = state.threadReply;
    if (!reply || !reply.mirror) return;
    reply.mirror.style.height = `${reply.root.getBoundingClientRect().height}px`;
  }

  function fitThreadReplyCard() {
    const reply = state.threadReply;
    if (!reply || !state.primaryPane) return;
    const card = reply.card;
    if (!card || !card.isConnected) return;
    if (fullViewState()) {
      // The reply sits in its card, under its block: scrolled to, not docked.
      if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    const cardTop = getProjectedOffsetTop(card);
    fitSpanOnPane(cardTop, cardTop + card.offsetHeight, isInSecondaryPane(card) ? 'right' : 'left');
  }

  function openThreadReply(card, thread) {
    collapseThreadReply(); // another card's open reply rests as its draft
    // A reply is begun when its draft is: one resting from before keeps its start.
    if (!String(state.replyDrafts.get(thread.id) || '').trim() || !state.replyStartedAt.has(thread.id)) {
      state.replyStartedAt.set(thread.id, Date.now());
    }
    const counterpart = counterpartKeepBox(card);
    refreshThreadFoot(card, thread, { composing: true });
    refreshThreadFoot(counterpart, thread, { composing: true });
    const pendingCount = sendsWithIt({ except: thread.id });
    const composer = createComposer({
      placeholder: 'Reply...',
      seed: state.replyDrafts.get(thread.id) || '',
      rows: 2,
      onCancel: () => closeThreadReply(),
      onInput: () => {
        autoGrowTextarea(composer.textarea);
        syncThreadReplyMirror();
        fitThreadReplyCard();
      },
      actions: [
        { label: 'Discard', onClick: () => closeThreadReply({ discard: true }) },
        // Every Send is a Send all: comments, edits and other replies waiting go with it.
        { label: pendingCount > 0 ? `Send all (${pendingCount + 1})` : 'Send', primary: true, title: 'Enter', onClick: () => submitThreadReply(thread, composer) },
        toPromptAction(() => submitThreadReply(thread, composer, { toPrompt: true })),
      ],
    });
    composer.textarea.spellcheck = true;
    const holder = document.createElement('div');
    holder.className = 'md-thread-reply';
    holder.appendChild(composer.root);
    card.appendChild(holder);
    let mirror = null;
    if (counterpart) {
      mirror = document.createElement('div');
      mirror.className = 'md-thread-reply-spacer';
      counterpart.appendChild(mirror);
    }
    state.threadReply = { root: holder, threadId: thread.id, composer, mirror, card, thread };
    autoGrowTextarea(composer.textarea);
    syncThreadReplyMirror();
    fitThreadReplyCard();
    composer.focus();
  }

  async function submitThreadReply(thread, composer, { toPrompt = false } = {}) {
    if (typeof addMarkdownThreadMessage !== 'function') return;
    const text = composer.textarea.value.trim();
    if (!text || composer.primaryButton.disabled) return;
    composer.primaryButton.disabled = true;
    if (pendingBatchCount() > 0) {
      const sent = await sendEditBatch({ toPrompt, host: composer.root, reply: { threadId: thread.id, body: text } });
      if (!sent) composer.primaryButton.disabled = false;
      return;
    }
    const doc = state.resolvedPath || state.filePath;
    try {
      const sendOptions = await prepareMarkdownSend(composer.root, doc);
      if (!sendOptions) { composer.primaryButton.disabled = false; return; }
      const result = await addMarkdownThreadMessage(withUnseen({
        docPath: doc,
        threadId: thread.id,
        body: text,
        allowMissingRunbook: sendOptions.allowMissingRunbook,
        toPrompt,
      }, replyUnseen(thread.id)));
      if (!result || !result.success) {
        if (typeof showToast === 'function') showToast((result && result.error) || 'Could not send reply');
        composer.primaryButton.disabled = false;
        return;
      }
      state.threadReply = null; // its holder vanishes in the re-render
      state.replyDrafts.delete(thread.id);
      state.replyStartedAt.delete(thread.id);
      if (state.draftCtx) state.draftCtx.replyIds.delete(thread.id); // main sent it in the draft's place
      // Replying makes the thread sent again (main.js), the agent's move,
      // the same state as a fresh comment, so it rests as the waiting line:
      // the Send moved the turn past the one its card was opened in
      // (openedByHand).
      adoptThreadStore(result.data);
      if (!toPrompt) sentFromViewer();
      if (state.pendingRefreshResult) state.pendingRefreshBeforeSend = true;
      if (!applyPendingMarkdownRefreshIfReady()) layoutSpread(); // what the open reply held lands with it
      if (typeof showToast === 'function') showToast('Reply sent');
    } catch (error) {
      if (typeof showToast === 'function') {
        showToast(error && error.message ? error.message : 'Could not send reply');
      }
      composer.primaryButton.disabled = false;
    }
  }

  function getAnchorElementsById(id) {
    if (!id || !state.spreadLayout) return [];
    return Array.from(state.spreadLayout.querySelectorAll(`[data-md-anchor-id="${escapeSelectorValue(id)}"]`));
  }

  function findAnchorElementByText(matchText) {
    const needle = String(matchText || '').trim();
    if (!needle || !state.article) return null;
    const normalizedNeedle = needle.replace(/\s+/g, ' ');
    for (const el of state.article.querySelectorAll('[data-md-anchor-id]')) {
      const text = getRenderedText(el).replace(/\s+/g, ' ');
      if (text.includes(normalizedNeedle)) return el;
    }
    return null;
  }

  // matchText quoted from the terminal is raw markdown source — a diff row, a
  // grep hit — so it still carries the syntax the rendered text sheds: ## on
  // headings, ** around emphasis, backticks, list markers. Find the source
  // line it sits on and map that through the anchors; the rendered-text scan
  // above stays for text quoted from rendered prose.
  function findAnchorElementBySourceText(matchText, { prefix = false } = {}) {
    const needle = String(matchText || '').trim();
    if (!needle || !state.doc || !state.sourceText) return null;
    const lines = state.sourceText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const matches = prefix ? lines[i].trimStart().startsWith(needle) : lines[i].includes(needle);
      if (!matches) continue;
      const anchor = findAnchorForLine(state.doc.anchors, i + 1);
      const el = anchor ? getAnchorElement(anchor) : null;
      if (el) return el;
    }
    return null;
  }

  function findAnchorElementByExcerpt(text) {
    const literal = findAnchorElementBySourceText(text) || findAnchorElementByText(text);
    if (literal) return literal;

    // A terminal preview may append dots after clipping a source row, even
    // mid-word. Prefer a literal match so punctuation in the file still wins.
    const prefix = text.replace(/\s*(?:\.{3}|…)$/, '');
    return prefix !== text ? findAnchorElementBySourceText(prefix, { prefix: true }) : null;
  }

  // view 'column': a jump that finds its target opens the document in one
  // column on it (enterColumnFocus). The pages are landed on first all the
  // same, so they are there, on the target, when the column is left.
  // endLine: the jump is to a range of lines (a review's card, web-viewer-
  // preload.js bindDocLinks). Every block it covers is marked, and the
  // column puts the span in its middle, or a span taller than the screen
  // by its top.
  function landAt({ line, endLine, matchText, landingKind, view, keepKeyboard = false } = {}) {
    clearLandingTarget();
    if (!state.doc || !state.article || !state.primaryPane) return;

    // Number(null) and Number('') are 0, which would masquerade as a real
    // line request (lines are 1-based) and trip the "Line 0 not found" toast on
    // a plain file open. Collapse the no-line inputs to NaN so hasLine and the
    // reportLandingResult guard both treat them as "no line requested".
    const requestedLine = (line == null || line === '') ? NaN : Number(line);
    const hasLine = Number.isFinite(requestedLine);
    const requestedText = String(matchText || '').trim();
    const hasMatchText = requestedText.length > 0;

    // Resolve the block to land on, tracking how we got there so we can mirror the
    // IDE navigation feedback (exact / nearest / not found) instead of silently
    // falling back to the top of the document.
    let target = null;
    let resolution = 'none'; // 'exact' | 'nearest' | 'text' | 'first' | 'none'
    const requestedEnd = (endLine == null || endLine === '') ? NaN : Number(endLine);
    const spanned = hasLine && Number.isFinite(requestedEnd) && requestedEnd !== requestedLine
      ? findAnchorsForRange(state.doc.anchors, requestedLine, requestedEnd)
        .filter((covered) => getAnchorElement(covered))
      : [];
    if (spanned.length) {
      target = getAnchorElement(spanned[0]);
      resolution = 'exact';
    }
    const anchor = hasLine && !target ? findAnchorForLine(state.doc.anchors, requestedLine) : null;
    if (anchor) {
      target = getAnchorElement(anchor);
      if (target) {
        resolution = (anchor.startLine <= requestedLine && anchor.endLine >= requestedLine)
          ? 'exact'
          : 'nearest';
      }
    }
    if (!target && hasMatchText) {
      const textTarget = findAnchorElementByExcerpt(requestedText);
      if (textTarget) { target = textTarget; resolution = 'text'; }
    }
    if (!target) {
      target = state.article.querySelector('[data-md-anchor-id]');
      if (target) resolution = 'first';
    }
    if (!target) {
      // Nothing renderable to land on (e.g. empty document).
      if (hasLine) reportLandingResult('none', requestedLine);
      else if (hasMatchText) showMarkdownTextLandingMiss(requestedText);
      return;
    }

    // Mark and flash the landed block only when we hit a requested target. A
    // plain file open (resolution 'first') has nothing to point at, and a miss
    // falls back to the same first block, where a marker would claim a landing.
    const hit = resolution === 'exact' || resolution === 'nearest' || resolution === 'text';
    const anchorId = target.getAttribute('data-md-anchor-id');
    // In a table the landing is the row the line or the text is on.
    const row = hit && anchorId
      ? landingRowOf(target, resolution === 'text' ? NaN : Math.min(requestedLine, Number.isFinite(requestedEnd) ? requestedEnd : requestedLine), resolution === 'text' ? requestedText : '')
      : null;
    const landing = { id: anchorId, row };
    // A range: each block it covers, and in one table the rows it covers.
    let landings = [landing];
    if (spanned.length > 1) {
      landings = spanned.map((covered) => ({ id: covered.id, row: null }));
    } else if (spanned.length === 1 && row != null) {
      const lastRow = landingRowOf(target, Math.max(requestedLine, requestedEnd), '');
      landings = [];
      for (let at = row; at <= (lastRow == null ? row : lastRow); at++) landings.push({ id: anchorId, row: at });
    }
    const last = landings.length > 1 ? landings[landings.length - 1] : null;
    const landedEls = anchorId ? landings.flatMap(landingElements) : [target];
    if (hit) for (const el of landedEls) el.classList.add('md-landing-target');

    const landedRow = row == null ? null : target.querySelectorAll('tr')[row];
    const targetTop = contentOffsetTop(target)
      + (landedRow ? landedRow.getBoundingClientRect().top - target.getBoundingClientRect().top : 0);
    const desiredTop = Math.max(0, targetTop - state.primaryPane.clientHeight * 0.35);
    state.primaryPane.scrollTop = desiredTop;
    state.spreadGridTop = desiredTop; // landing jump re-bases the grid
    syncSecondaryPane();
    // Before the flash and the toasts, which are then the column's to show.
    // A document opens in the column, on what the jump found or from its
    // top, unless the reader has the pages up by hand (state.layout); a
    // jump to a line from the terminal is for the column even then.
    if (hit && view === 'column') enterColumnFocus(target, { row, to: last, jumped: true, keepKeyboard });
    else if (state.layout === 'column') enterColumnFocus(hit ? target : null, { row, to: hit ? last : null, keepKeyboard });
    if (hit) applyLandingPulse(landedEls, landingKind, landings);
    reportLandingResult(resolution, requestedLine);
    if (!hasLine && hasMatchText && resolution !== 'text') {
      showMarkdownTextLandingMiss(requestedText);
    }
  }

  // Toast feedback mirroring the IDE jump (showNavigationFeedback): silent on an
  // exact hit, a warning when we could only land near the requested target, an
  // error when the line could not be resolved at all. Plain file opens stay
  // quiet because there is no requested target to miss.
  function reportLandingResult(resolution, requestedLine) {
    if (typeof showToast !== 'function') return;
    if (!Number.isFinite(requestedLine)) return;
    if (resolution === 'exact') return;
    if (resolution === 'nearest' || resolution === 'text') {
      const fallback = resolution === 'text' ? 'showing matched text' : 'showing nearest section';
      showToast(`Line ${requestedLine} not found — ${fallback}`, { variant: 'warn' });
    } else {
      showToast(`Line ${requestedLine} not found`, { variant: 'error' });
    }
  }

  function showMarkdownTextLandingMiss(matchText) {
    if (typeof showToast !== 'function') return;
    const preview = String(matchText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    showToast(preview ? `Text not found in markdown: ${preview}` : 'Text not found in markdown', { variant: 'warn' });
  }

  // A doc already up stays live (its poll, its threads, its place) until the
  // next one has loaded, so a link to a file that is not there costs a toast,
  // never the doc being read. A cold open has nothing to keep: the band shows
  // the load and, on a miss, the error.
  async function open({ filePath, line, endLine, matchText, landingKind, view, thread, fragment, keepKeyboard = false } = {}) {
    if (!filePath || typeof readMarkdownFile !== 'function') return false;
    const request = ++state.openRequest;
    const replacing = isOpen() && !!state.doc;
    if (!replacing) {
      resetForNextDoc();
      state.doc = null; // nothing may redraw the previous doc over the load or its error
      showLoading(filePath);
      if (typeof onOpen === 'function') onOpen(filePath);
    }
    const readToken = state.openToken;

    let result;
    try {
      result = await readMarkdownFile(filePath);
    } catch (error) {
      result = { success: false, error: error && error.message };
    }
    // The document's store is read with it, its drafts to draw with it
    // (restoreDrafts): their edits hold the thread layer's renders, so the
    // poll's read would not draw them. What waits on the document shown now
    // is rested and written first, so the document opened again has it.
    let store = null;
    if (result && result.success && typeof syncMarkdownDrafts === 'function' && typeof readMarkdownThreads === 'function') {
      if (replacing && request === state.openRequest) {
        settleForViewChange();
        syncDrafts();
      }
      await draftChain;
      try {
        const read = await readMarkdownThreads({ docPath: result.path || filePath });
        store = read && read.success ? read.data : null;
      } catch {}
    }
    // A later open, or a close, owns the band now.
    if (request !== state.openRequest || readToken !== state.openToken) return false;
    if (!result || !result.success) {
      const message = `${(result && result.error) || 'Could not load markdown'}: ${filePath}`;
      if (!replacing) showError(message);
      if (typeof showToast === 'function') showToast(message);
      return false;
    }

    const token = replacing ? resetForNextDoc() : readToken;
    if (replacing && typeof onOpen === 'function') onOpen(filePath);
    state.filePath = filePath;
    state.resolvedPath = result.path || filePath;
    state.sourceText = result.content || '';
    state.doc = renderMarkdownDocument(state.sourceText, markdownImageOptions(result));
    state.fileSignature = getMarkdownReadSignature(result);
    state.fileStatSignature = getMarkdownStatSignature(result);
    state.fileMtimeMs = Number.isFinite(result.mtimeMs) ? result.mtimeMs : null;
    state.draftCtx = { doc: state.resolvedPath, ids: new Set(), replyIds: new Set() };
    if (store) adoptThreadStore(store);
    setTitle(state.resolvedPath);
    band.open();
    requestAnimationFrame(() => {
      // Draws the document, then its drafts on it.
      relayoutThroughQueuedComments();
      if (store && token === state.openToken) {
        restoreDrafts(store);
        reapplyEditDecorations();
        syncWaiting();
      }
      startMarkdownAutoRefresh(token);
      landAt({ line, endLine, matchText, landingKind, view, keepKeyboard });
      if (fragment) followFragment(fragment);
      readPolledThreadStore(token).then((update) => {
        if (update) adoptPolledThreadStore(update);
        // Opened from a thread's reference: on that thread, once its store is read.
        if (thread && token === state.openToken && !showThread(thread, { keepKeyboard })) {
          showToast('That comment is no longer with this document');
        }
      });
    });
    return true;
  }

  // A notice over the document from where it was opened: a review's card
  // whose lines are not this file's as it stands (renderer.js,
  // openReviewDoc). For the document at filePath only, and until it is
  // dismissed or another document opens.
  function setNotice(text, { filePath } = {}) {
    if (!state.scroll || (filePath && filePath !== state.filePath)) return false;
    if (!state.notice) {
      const el = document.createElement('div');
      el.className = 'md-review-notice';
      el.setAttribute('role', 'status');
      const words = document.createElement('span');
      words.className = 'md-review-notice-text';
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = '\u2715';
      dismiss.setAttribute('aria-label', 'Dismiss');
      dismiss.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); });
      dismiss.addEventListener('click', (event) => { event.stopPropagation(); clearNotice(); });
      el.addEventListener('mousedown', (event) => event.stopPropagation());
      el.append(words, dismiss);
      state.scroll.appendChild(el);
      state.notice = el;
    }
    state.notice.firstChild.textContent = text || '';
    state.notice.hidden = !text;
    return !!text;
  }
  function clearNotice() {
    if (state.notice) state.notice.hidden = true;
  }

  // Drop everything the viewer holds for the doc it shows; the new token
  // retires that doc's poll.
  function resetForNextDoc() {
    clearNotice();
    fullscreenViewer.close(false);
    exitFullView({ restore: false, follows: true });
    const token = ++state.openToken;
    reservedArticleImages.clear();
    stopMarkdownAutoRefresh();
    leaveDrafts();
    if (state.search.isOpen && typeof closeSearchBar === 'function') {
      closeSearchBar();
    } else {
      closeSearch();
    }
    closeActiveCard();
    clearQueuedMarkdownComments();
    clearActiveTarget();
    clearMarkdownChangeHighlightState();
    closeThreadReply({ render: false });
    state.replyDrafts.clear();
    state.replyStartedAt.clear();
    state.threadStore = null;
    state.threadStoreSig = '';
    state.agentMarks = null;
    state.agentLandTargets = [];
    state.unseenTargets.clear();
    unseen.reset();
    state.threadRenderPending = false;
    state.resolvedExpanded = new Map();
    state.foldedFresh = new Set();
    state.openQuotes = new Set();
    state.cellGaps = new Set();
    state.editing = null;
    state.blockOverlays = new Map();
    state.imageVersions = new Map();
    state.imageRefreshPending = false;
    return token;
  }

  // Ctrl/Cmd/Alt: the modifiers that make a click follow a link instead of
  // arming the block under it.
  function isFollowModifier(event) {
    return !!(event && (event.ctrlKey || event.metaKey || event.altKey));
  }

  // Where a clicked link goes. A web URL leaves for the browser; a path opens the
  // file it names, which for another .md is this same viewer showing that doc;
  // a #fragment goes to the heading it names, in this doc or that one. Everything else is
  // swallowed — the app shell must never navigate.
  function followLink(link) {
    const target = classifyMarkdownLink(link.getAttribute('href') || '', state.resolvedPath || state.filePath);
    if (target.kind === 'external') {
      if (typeof openURL === 'function') openURL(target.url);
      return;
    }
    if (target.kind === 'fragment') {
      followFragment(target.fragment);
      return;
    }
    if (target.kind !== 'path' || typeof openDocPath !== 'function') return;
    // What waits here unsent stays in this doc's store (leaveDrafts), so the
    // link is followed whatever waits.
    openDocPath(target.path, target.fragment);
  }

  // A link to a heading of this doc (#where-this-stands, GitHub's id for
  // it): the heading is shown and flashes, as a line jumped to does. In the
  // column it comes to the top of the screen, where its section is read
  // from; on the pages, onto a page, and the pages stay put when one already
  // shows it. A table alone first gives the screen back to the view it was
  // opened from.
  function followFragment(fragment) {
    const heading = findHeadingByFragment(state.doc && state.doc.headings, fragment);
    if (!heading || !heading.anchorId || !getAnchorElement({ id: heading.anchorId })) {
      if (typeof showToast === 'function') showToast(`No heading here for #${fragment}`, { variant: 'warn' });
      return;
    }
    if (state.tableFocus) {
      exitTableFocus();
      if (state.tableFocus) return; // still going full screen; it leaves when there
    }
    const target = getAnchorElement({ id: heading.anchorId });
    if (!target) return;
    if (state.columnFocus) {
      state.columnFocus.hold = null;
      putColumnPlace({ id: heading.anchorId, at: COLUMN_HEAD }, { smooth: true });
    } else {
      bringIntoSpread(target);
    }
    clearLandingTarget();
    const landing = { id: heading.anchorId, row: null };
    const landedEls = landingElements(landing);
    for (const el of landedEls) el.classList.add('md-landing-target');
    applyLandingPulse(landedEls, 'anchor', landing);
  }

  function handleArticleDoubleClick(event) {
    if (!band.isOpen() || state.editing || isFollowModifier(event)) return;
    // Full screen already: a double click selects its word, as in a body cell.
    if (state.tableFocus) return;
    // Beside the text, it asks for the block it is level with in the middle
    // of the column: from a page the column opens there, and in the column
    // it comes there.
    const beside = event.shiftKey ? null : blockBeside(event);
    if (beside) {
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      if (state.columnFocus) centreInColumn(beside);
      else enterColumnFocus(beside);
      return;
    }
    const image = event.target.closest?.('.md-viewer-body img');
    if (image) {
      // Its viewer is another element that would take the screen from the
      // column, which has it; where a view fills the window the image goes
      // over the column instead (fullscreen-viewer.js), and the column is
      // as it was under it.
      if (state.columnFocus && !imageOpensOverColumn()) return;
      const target = image.closest('[data-md-anchor-id]');
      if (!target) return;
      event.preventDefault();
      if (image !== state.activeImage && !state.activeCard && !state.threadReply) {
        armBlock(target, { image, link: image.closest('a[href]') });
      }
      // Closed, it leaves the reader in the column: the one it is over, or
      // the one an image expanded from the pages is left for. A page whose
      // views take the screen itself (no preload: a harness) gets its pages
      // back, since the screen just given up cannot be taken again unasked.
      const fills = !!(window.pty && window.pty.viewsFillWindow);
      openImageInspector(fullscreenViewer, image, state.columnFocus ? () => focusViewer()
        : (fills ? columnOnClose(target, image) : restoreSpreadOnClose()), { onBar: (press) => viewBarPressed(press) });
      return;
    }

    const table = event.target.closest?.('.md-viewer-body thead')?.closest('table[data-md-anchor-id]');
    if (!table || event.shiftKey) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    if (table !== state.activeTarget || state.activeSelection || state.activeImage) {
      armBlock(table, { link: event.target.closest('a[href]') });
    }
    enterTableFocus(table);
  }

  // ── A table full screen ────────────────────────────────────────────────
  // The left page's copy of the table, shown alone and scrolling both ways
  // (full-view.js). It is the page's own table and the page's own
  // state, so a click, a key, a queued comment or a pending edit is the same
  // thing in both views, and crossing between them carries all of it. What
  // differs is everything the spread does to stand in for scrolling: turning
  // pages, aligning them, and fitting a composer onto one. Each of those asks
  // state.tableFocus and stands down.
  function focusedTable() {
    return state.tableFocus ? getAnchorElement({ id: state.tableFocus.anchorId }) : null;
  }

  // The column's measure is a paragraph's and too narrow for a table of
  // many columns: alone, a table has the view's width, in its upper half,
  // with the terminal in the half under it (full-view.js). From the column
  // it takes the column's place on the screen the column has, and gives it
  // back; from a page it takes the screen, and gives it to the column.
  function enterTableFocus(table) {
    if (!band.isOpen() || state.tableFocus || !fullView || fullscreenViewer.isOpen()) return false;
    if (!table || table.tagName !== 'TABLE' || !table.isConnected) return false;
    const anchorId = getAnchorIdForTarget(table);
    if (!anchorId || !getAnchorElement({ id: anchorId })) return false;
    // What is armed stays the page's: the table opens with nothing armed, so
    // the first Esc closes it, and the page gets its target back on return.
    const armed = !state.activeImage && getAnchorIdForTarget(state.activeTarget) === anchorId
      ? { cell: (state.activeSelection && state.activeSelection.cell) || null }
      : null;
    const pane = isInSecondaryPane(table) ? 'right' : 'left';
    const focusBefore = document.activeElement;
    settleForViewChange();
    closeSearchForViewChange();
    const shown = getAnchorElement({ id: anchorId });
    if (!shown) return false;
    // A table is left for the column, whichever view it was opened from:
    // the column is where a document is worked on, and a way out that led
    // to one of two places was one more thing to keep in mind. Opened from
    // the column, the column is put by: where its table is on the screen
    // is where the column is found again, whatever is written above it
    // meanwhile. Opened from the pages, the column it is left for is made
    // here, and has the table in the middle of its screen.
    const over = state.columnFocus;
    const vp = over ? viewportRectOf(state.primaryPane) : null;
    const column = over || {
      hold: null,
      focusBefore,
      jumped: false,
      stepped: null,
      page: { top: state.primaryPane.scrollTop, gridTop: state.spreadGridTop, token: state.openToken },
    };
    state.layout = 'column';
    state.tableFocus = {
      anchorId,
      nextAnchorId: null,
      armed,
      pane,
      focusBefore: column.focusBefore,
      // The pages under either view, for when the screen is given up.
      page: column.page,
      column: { focus: column, at: over ? (vp ? shown.getBoundingClientRect().top - vp.top : COLUMN_HEAD) : 'middle' },
    };
    if (over) {
      over.hold = null;
      over.stepped = null;
      state.columnFocus = null;
      fullView.swap(anchorId);
    } else {
      fullView.enter(anchorId);
    }
    barToView(); // the band's bar is under the table
    syncTableFocus();
    state.primaryPane.scrollTop = 0;
    state.primaryPane.scrollLeft = 0;
    focusViewer();
    return true;
  }

  // Crossing between the page and the full-screen table is a click
  // elsewhere to whatever is open: a typed comment rests as its queued row,
  // a reply as its draft, an edit as its marks. Nothing typed is lost, and
  // all of it shows in the other view. (Going in, the right page's copy is
  // not shown, and a composer may be sitting in it; coming out, the table
  // leaves the document for a moment, and a field in it loses the keyboard.)
  function settleForViewChange() {
    cancelVdrag();
    if (state.threadReply) collapseThreadReply();
    if (state.activeCard) {
      if (getActiveMarkdownCommentText()) queueActiveMarkdownCommentDraft();
      else closeActiveCard({ restoreQueuedDraft: !!state.activeCard.queueMode });
    }
    if (state.editing) commitBlockEditor();
    clearActiveTarget();
  }

  // Leaving full screen takes the page out of the document and puts it back
  // (full-view.js), which collapses every live range in it: the
  // selection and thread highlights. A render draws them again.
  function redrawAfterFullView() {
    if (!state.doc || !state.article) return;
    // Not under an armed block or an open composer, whose DOM a render replaces.
    if (state.activeTarget || state.activeCard || state.editing || state.threadReply) {
      updateSelectionHighlights();
      return;
    }
    relayoutThroughQueuedComments();
  }

  // restore: false when the document itself is going (the band closes, or
  // another doc takes it). rearm: false when the band is rolling up, which
  // drops the armed target anyway. all: the screen itself is gone, so a
  // table opened from the column does not go back to it.
  function exitTableFocus({ restore = true, rearm = true, all = false, follows = false } = {}) {
    const focus = state.tableFocus;
    if (!focus || !fullView) return false;
    // A close asked for while the window is still animating into full screen
    // happens when it has arrived (full-view.js). The closes that
    // cannot wait, below, are not the user's and not within that half second.
    if (restore && rearm && fullView.settling()) {
      if (!focus.closing) {
        focus.closing = true;
        fullView.whenStill(() => { if (state.tableFocus === focus) exitTableFocus({ all }); });
      }
      return true;
    }
    closeSearchForViewChange();
    if (!restore) {
      state.tableFocus = null;
      barToBand();
      fullView.leave({ follows });
      return true;
    }
    // The armed cell crosses to the page; with none armed here, the page's
    // own target comes back.
    let cell;
    const selection = state.activeSelection;
    if (rearm && !state.activeCard && !state.editing && !state.threadReply) {
      if (state.activeTarget && (!selection || selection.cell)) cell = (selection && selection.cell) || null;
      else if (!state.activeTarget && focus.armed) cell = focus.armed.cell;
    }
    settleForViewChange();
    // Opened from the column: the column again, on the screen it still has,
    // with its table where it was.
    if (focus.column && rearm && !all) {
      state.tableFocus = null;
      state.columnFocus = focus.column.focus;
      fullView.swap(null);
      state.primaryPane.scrollLeft = 0;
      syncSecondaryPane();
      putColumnPlace({ id: focus.anchorId, at: focus.column.at });
      const table = cell !== undefined ? getAnchorElement({ id: focus.anchorId }) : null;
      if (table) armBlock(table, { cell: cellAt(table, cell) });
      focusViewer();
      return true;
    }
    state.tableFocus = null;
    barToBand();
    fullView.leave();
    if (focus.page.token !== state.openToken || !state.primaryPane) return true;
    state.spreadGridTop = focus.page.gridTop;
    updateBottomSpacer();
    state.primaryPane.scrollLeft = 0;
    state.primaryPane.scrollTop = focus.page.top;
    redrawAfterFullView();
    if (!band.isOpen()) return true; // rolled up: laid out when it shows again
    realignPagesPreservingTop();
    scheduleArticleImageSettle();
    // Back on the page the table was opened from, or the one it is on now.
    bringIntoSpread(getAnchorElement({ id: focus.anchorId }));
    if (cell !== undefined) {
      const onPage = tableCopyOnPage(focus.anchorId, focus.pane);
      if (onPage) armBlock(onPage, { cell: cellAt(onPage, cell) });
    }
    if (rearm) {
      // Back where the keyboard was (the Table only button, a page's block).
      const back = focus.focusBefore && focus.focusBefore.isConnected && state.shell.contains(focus.focusBefore)
        ? focus.focusBefore : state.shell;
      try { back.focus({ preventScroll: true }); } catch {}
      if (document.activeElement !== back) focusViewer(); // the button went with its target
    }
    return true;
  }

  function exitFullView(options) {
    return state.tableFocus ? exitTableFocus(options) : exitColumnFocus(options);
  }

  // A table's button out, and Esc. A table goes back to the column,
  // whichever view it was opened from. The column is left for the terminal:
  // the band rolls up, with the column to come back to (onHide,
  // resumeColumn), and the document is not closed. Nothing typed and not
  // sent is lost that way, the handle says while there is some (onHide),
  // and what the agent writes next brings the band back (viewer-band.js).
  // The two pages are the document's other view and have their own button
  // (onPages).
  function backFromFullView() {
    if (state.tableFocus || !state.columnFocus) return exitFullView();
    // A window still on its way into full screen is left when it has arrived.
    if (fullView && fullView.settling()) {
      const focus = state.columnFocus;
      fullView.whenStill(() => { if (state.columnFocus === focus) backFromFullView(); });
      return true;
    }
    band.hide();
    return true;
  }

  // The band rolled up or closed: pages that were up by the reader's hand
  // were theirs until now, and what is shown next is in the first view.
  function leftPages() {
    if (state.layout === 'pages') state.layout = firstView();
  }

  // The two pages from a view over them: at full (the column's button to
  // them), or at the split, over the terminal (split: the modifier on a
  // view's bar, the size chord). They are the reader's view from here on,
  // until the band next rolls up or the column is asked for again
  // (state.layout).
  function showPagesFromFullView({ split = false } = {}) {
    if (!fullViewState()) return false;
    // A window still on its way into full screen is left when it has arrived.
    if (fullView && fullView.settling()) {
      const focus = fullViewState();
      fullView.whenStill(() => { if (fullViewState() === focus) showPagesFromFullView({ split }); });
      return true;
    }
    state.layout = 'pages';
    state.columnResume = null;
    exitFullView({ all: true });
    if (split) band.pagesSplit();
    else band.pagesFull();
    return true;
  }

  // A view over the pages is left (the three columns, a table alone, an
  // image expanded): for the split (the two pages over the terminal), or
  // for the terminal alone, the band rolled up with the view to come back
  // to.
  function leaveView({ split = false } = {}) {
    // An image over the view goes with it, and is not come back to. It had
    // the keyboard, which is the viewer's again: the band hands it on to
    // the terminal when it rolls up (viewer-band.js, hide).
    const image = fullscreenViewer.isOpen();
    fullscreenViewer.close(false);
    if (image) focusViewer();
    if (!split) {
      if (state.columnFocus && !state.tableFocus) backFromFullView();
      else band.hide();
      return true;
    }
    if (fullViewState()) return showPagesFromFullView({ split: true });
    // An image expanded from the pages: the pages again, at the split.
    state.layout = 'pages';
    state.columnResume = null;
    band.pagesSplit();
    return true;
  }
  // A view's bar pressed off its buttons (full-view.js, bindViewBar; the
  // expanded image's too): the bar's own gesture, the same under every
  // view. A click leaves for the terminal alone; with the modifier it is
  // the split.
  function viewBarPressed(event) {
    band.stepped();
    leaveView({ split: !!(event && (event.metaKey || event.ctrlKey)) });
  }

  // Where the column is, to come back to: its first block on the screen and
  // how far down it is. Under a table opened from the column, the table
  // where the column had it. Null when the column is not up.
  function columnPlaceNow() {
    if (state.tableFocus) {
      const under = state.tableFocus.column;
      return under ? { id: state.tableFocus.anchorId, at: under.at, token: state.openToken } : null;
    }
    if (!state.columnFocus) return null;
    // A hold past its time is where the column was put, not where the
    // reader has it now.
    const held = state.columnFocus.hold;
    const place = (held && Date.now() <= held.until ? held : null) || blockAtTop(state.primaryPane);
    return place ? { id: place.id, row: place.row, at: place.at, token: state.openToken } : { token: state.openToken };
  }

  // The band is shown again (the chord, a press on its handle, the agent's
  // content): in the column, if that is the reader's view, where it was.
  function resumeColumn({ keepKeyboard = false } = {}) {
    if (state.layout !== 'column' || fullViewState() || !state.doc) return false;
    const resume = state.columnResume;
    state.columnResume = null;
    const place = resume && resume.token === state.openToken && resume.id ? resume : null;
    return enterColumnFocus(null, { place: place ? { id: place.id, row: place.row, at: place.at } : null, keepKeyboard });
  }

  // ── The document in one column, full screen ────────────────────────────
  // The left page's article as it is, scrolling, at a page's measure in the
  // middle of the screen (full-view.js): for reading, commenting and editing
  // with nothing else in sight. A spread's pages are as wide as the window
  // makes them and turn; this is one long page that scrolls. It is the
  // page's own article and the page's own state, as a table full screen is,
  // and each thing the spread does to stand in for scrolling stands down
  // for it the same way (fullViewState).

  // How long the column keeps the block it opened on where it put it: the
  // window is still growing into full screen, and each size it passes
  // through would leave the block somewhere else.
  const COLUMN_HOLD_MS = 2000;
  // The room above a block too tall to be put in the middle.
  const COLUMN_HEAD = 24;

  // The block a point beside the text is level with: the point lies in the
  // blank to the left or right of a page's column of text (its margins, and
  // the space between the pages), and the block is the one whose line is at
  // that height on that page, or the nearest. Null for a point on the text,
  // or on anything laid among it.
  function blockBeside(event) {
    const target = event.target;
    if (!target || !target.closest || !state.spreadLayout || !state.spreadLayout.contains(target)) return null;
    const within = target.closest('.md-viewer-body');
    if (within && target !== within) return null;
    const x = event.clientX;
    let page = null;
    for (const article of [state.article, state.secondaryArticle]) {
      if (!article || !article.getClientRects().length) continue;
      const rect = article.getBoundingClientRect();
      const style = window.getComputedStyle(article);
      const left = rect.left + (parseFloat(style.paddingLeft) || 0);
      const right = rect.right - (parseFloat(style.paddingRight) || 0);
      if (x >= left && x <= right) return null; // in the column of text, between two blocks
      const away = x < left ? left - x : x - right;
      if (!page || away < page.away) page = { article, left, right, away };
    }
    return page ? blockLevelWith(page.article, event.clientY, page) : null;
  }

  // The block of `article` at the height `y`: the one whose text a caret
  // lands in there, tried at a few places across the column since a line may
  // be short or indented; failing that the deepest block that height
  // crosses, or the nearest one on screen.
  function blockLevelWith(article, y, { left, right } = article.getBoundingClientRect()) {
    for (const x of [left + 12, (left + right) / 2, right - 12]) {
      const point = resolveArticlePoint(x, y);
      const block = point ? getArticleAnchorById(article, point.anchorId) : null;
      if (block) {
        const rect = block.getBoundingClientRect();
        if (y >= rect.top - 1 && y <= rect.bottom + 1) return block;
      }
    }
    const pane = viewportRectOf(article.parentElement);
    let best = null;
    for (const block of getArticleAnchors(article)) {
      const rect = block.getBoundingClientRect();
      if (!rect.height || (pane && (rect.bottom <= pane.top || rect.top >= pane.bottom))) continue;
      const away = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      // Of the blocks the height crosses, the deepest: it comes last.
      if (!best || away < best.away || (away === 0 && best.away === 0)) best = { block, away };
    }
    return best ? best.block : null;
  }

  // target: the block to open on, in the middle of the screen (row: the row
  // of it, where it is a table a jump landed in). Without one the column
  // opens where the left page is, or at `place`, where the column itself
  // was (resumeColumn). jumped: opened by a click in the terminal, which had
  // the keyboard and has it back after. The column is the reader's view
  // from here on (state.layout).
  // to: the last block (and row) of a range the target begins, which the
  // column puts in its middle with it (putColumnPlace).
  function enterColumnFocus(target, { row = null, to = null, jumped = false, place: given = null, keepKeyboard = false } = {}) {
    if (!band.isOpen() || fullViewState() || !fullView || fullscreenViewer.isOpen()) return false;
    if (!state.doc || !state.article || !state.primaryPane) return false;
    state.layout = 'column';
    const anchorId = target && target.isConnected ? getAnchorIdForTarget(target) : '';
    const place = given || (anchorId
      ? { id: anchorId, row, at: 'middle', to: to && to.id ? to : null }
      : (state.primaryPane.scrollTop > 0 ? blockAtTop(state.primaryPane) : null));
    const focusBefore = document.activeElement;
    // Read now: the terminal is about to come into the view, inside the shell.
    const keyboardInViewer = !!focusBefore && state.shell.contains(focusBefore);
    settleForViewChange();
    closeSearchForViewChange();
    state.columnFocus = {
      hold: place ? { ...place, until: Date.now() + COLUMN_HOLD_MS } : null,
      focusBefore,
      jumped,
      stepped: null,
      page: { top: state.primaryPane.scrollTop, gridTop: state.spreadGridTop, token: state.openToken },
    };
    fullView.enterColumn();
    barToView(); // the band's bar is under the column
    state.primaryPane.scrollTop = 0;
    state.primaryPane.scrollLeft = 0;
    syncColumnFocus();
    // keepKeyboard: the column came up for the agent's content, and the
    // keyboard is where the user left it, in the terminal as a rule.
    if (!keepKeyboard || keyboardInViewer) focusViewer();
    return true;
  }

  // The first block on a scroller's screen and how far down it is: the
  // deepest one its top edge cuts, or the first one under the edge.
  function blockAtTop(pane) {
    const vp = viewportRectOf(pane);
    if (!vp || !state.article) return null;
    let cut = null;
    for (const block of getArticleAnchors(state.article)) {
      const rect = block.getBoundingClientRect();
      if (!rect.height || rect.bottom <= vp.top + 1) continue;
      const place = { id: getAnchorIdForTarget(block), at: rect.top - vp.top };
      if (rect.top > vp.top + 1) return cut || place;
      cut = place;
    }
    return cut;
  }

  // Scroll the column until the block of `place` (or the row of it the place
  // names) is where the place says: in the middle of the screen (a block
  // taller than the screen, by its top), or so far down it. A place that
  // runs on to another block (`to`, a range's last) is the span from the
  // one's top to the other's bottom. False when the block is not there.
  function putColumnPlace(place, { smooth = false } = {}) {
    const pane = state.primaryPane;
    const block = place ? getAnchorElement({ id: place.id }) : null;
    const vp = viewportRectOf(pane);
    if (!block || !vp) return false;
    const boxOf = (one, el) => ((one.row != null && el.querySelectorAll('tr')[one.row]) || el).getBoundingClientRect();
    let rect = boxOf(place, block);
    if (!rect.height) return false;
    const lastBlock = place.to ? getAnchorElement({ id: place.to.id }) : null;
    const end = lastBlock ? boxOf(place.to, lastBlock) : null;
    if (end && end.height && end.bottom > rect.bottom) rect = { top: rect.top, height: end.bottom - rect.top };
    const at = place.at === 'middle' ? Math.max(COLUMN_HEAD, (pane.clientHeight - rect.height) / 2) : place.at;
    const top = pane.scrollTop + rect.top - vp.top - at;
    if (smooth && typeof pane.scrollTo === 'function'
      && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      pane.scrollTo({ top, behavior: 'smooth' });
    } else {
      pane.scrollTop = top;
    }
    return true;
  }

  // The block the column opened on stays where it was put while the window
  // settles; the reader's first press, wheel or key lets go of it.
  function holdColumnPlace() {
    const focus = state.columnFocus;
    if (!focus || !focus.hold) return;
    if (Date.now() > focus.hold.until || !putColumnPlace(focus.hold)) focus.hold = null;
  }

  // A double click beside a block, in the column: the block comes to the
  // middle of the screen. So does what the agent wrote, when its write
  // brings the column up (landOnAgentContent): a block, or a cell of a
  // table, and then it is the cell's row that comes to the middle, since
  // the table may be taller than the screen.
  function centreInColumn(el) {
    const focus = state.columnFocus;
    const block = el && el.closest ? el.closest('[data-md-anchor-id]') : null;
    const id = block ? getAnchorIdForTarget(block) : '';
    if (!focus || !id) return;
    focus.hold = null;
    const tr = el !== block ? el.closest('tr') : null;
    const row = tr && block.contains(tr) ? [...block.querySelectorAll('tr')].indexOf(tr) : -1;
    putColumnPlace(row >= 0 ? { id, row, at: 'middle' } : { id, at: 'middle' }, { smooth: true });
  }

  // Where the column is across a refresh, which renumbers the blocks: the
  // block held or the first one on screen, by its id in the new document.
  // Null when the write left nothing of it; the column then keeps its offset.
  function columnPlaceAfter(previousDoc, nextDoc, oldSource, newSource) {
    const focus = state.columnFocus;
    const held = focus.hold;
    focus.hold = null; // its id is the old document's
    const place = held || blockAtTop(state.primaryPane);
    const id = place ? anchorAfterRefresh(place.id, previousDoc, nextDoc, oldSource, newSource) : null;
    return id ? { id, at: place.at, hold: held ? { ...held, id } : null } : null;
  }

  // The new document is on the page: the column goes back to its block.
  function restoreColumnPlace(place) {
    const focus = state.columnFocus;
    if (!focus || !place) return;
    focus.hold = place.hold;
    putColumnPlace(place);
  }

  // Runs wherever the spread would align its pages (syncSecondaryPane): after
  // every render and every change to what rests under a block.
  function syncColumnFocus() {
    const focus = state.columnFocus;
    if (!focus || !fullView) return;
    state.primaryPane.style.height = '';
    state.secondaryPane.style.height = '';
    syncCellGaps(); // each open cell's notes, under its row
    holdColumnPlace();
    syncWaiting();
    syncWaitingCellMarks();
    // A composer that closed took the keyboard with it; the prompt it would
    // go back to is under the column.
    const active = document.activeElement;
    if (!active || active === document.body) focusViewer();
    checkUnseenSoon();
  }

  // restore: false when the document itself is going (the band closes, or
  // another doc takes it). rearm: false when the band is rolling up.
  function exitColumnFocus({ restore = true, rearm = true, follows = false } = {}) {
    const focus = state.columnFocus;
    if (!focus || !fullView) return false;
    // A close asked for while the window is still animating into full screen
    // happens when it has arrived (full-view.js).
    if (restore && rearm && fullView.settling()) {
      if (!focus.closing) {
        focus.closing = true;
        fullView.whenStill(() => { if (state.columnFocus === focus) exitColumnFocus(); });
      }
      return true;
    }
    closeSearchForViewChange();
    // Where the reader is: the block still held, or the one in the middle
    // of the screen. The spread comes back on it.
    let at = '';
    if (restore) {
      const vp = viewportRectOf(state.primaryPane);
      const block = focus.hold ? getAnchorElement({ id: focus.hold.id })
        : (vp ? blockLevelWith(state.article, vp.top + vp.height / 2) : null);
      at = block ? getAnchorIdForTarget(block) : '';
      settleForViewChange();
    }
    state.columnFocus = null;
    barToBand();
    fullView.leave({ follows });
    if (!restore || focus.page.token !== state.openToken || !state.primaryPane) return true;
    state.spreadGridTop = focus.page.gridTop;
    updateBottomSpacer();
    state.primaryPane.scrollLeft = 0;
    state.primaryPane.scrollTop = focus.page.top;
    redrawAfterFullView();
    if (!band.isOpen()) return true; // rolled up: laid out when it shows again
    realignPagesPreservingTop();
    scheduleArticleImageSettle();
    // Back on the pages the column was opened from, or the ones the reader
    // has read on to.
    if (at) bringIntoSpread(getAnchorElement({ id: at }));
    if (rearm) {
      const before = focus.focusBefore && focus.focusBefore.isConnected ? focus.focusBefore : null;
      const back = before && (focus.jumped || state.shell.contains(before)) ? before : state.shell;
      try { back.focus({ preventScroll: true }); } catch {}
      if (document.activeElement !== back) focusViewer();
    }
    return true;
  }

  // Where what waits rests, in the document's order; a cell stands for what
  // is on it.
  function waitingStops() {
    const rows = WAITING_AT_REST.split(', ').map((row) => `${row}:not([data-md-cell])`);
    return Array.from(state.article.querySelectorAll(['.md-cell-waiting', ...rows].join(', ')))
      .filter((el) => el.getClientRects().length > 0);
  }

  // The count's press on the pages: the next one, from what the left page
  // shows first, round and round, flashed where it is.
  function goToNextWaitingInPages() {
    if (!state.article || !state.primaryPane) return -1;
    const stops = waitingStops();
    if (!stops.length) return -1;
    let next = stops.indexOf(state.pagesStep.stepped) + 1;
    if (!next) next = Math.max(0, stops.findIndex((el) => getElementTopInPrimaryArticle(el) >= state.primaryPane.scrollTop));
    const stop = stops[next % stops.length];
    state.pagesStep.stepped = stop;
    bringIntoSpread(stop);
    const row = stop.closest('table') ? null : Array.from(state.article.querySelectorAll(WAITING_AT_REST)).indexOf(stop);
    const copy = row == null || !state.secondaryArticle ? null : state.secondaryArticle.querySelectorAll(WAITING_AT_REST)[row];
    for (const el of [stop, copy]) {
      if (!el) continue;
      el.classList.remove('md-landing-pulse', 'md-landing-pulse--anchor');
      void el.offsetWidth; // the animation again, on a second press
      startLandingPulseOn(el, 'md-landing-pulse--anchor');
    }
    return stops.length - 1 - (next % stops.length);
  }

  // The count's press, in the column: the next thing waiting comes to the
  // middle of the screen, in the document's order from the one last gone
  // to, round and round. What waits on a cell is the cell's corner mark;
  // anything else is its row under its block. Returns how many come after
  // the one gone to, in the document's order; -1 when nothing waits.
  function goToNextWaitingInColumn() {
    const focus = state.columnFocus;
    if (!focus || !state.article) return -1;
    const stops = waitingStops();
    if (!stops.length) return -1;
    const vp = viewportRectOf(state.primaryPane);
    let next = stops.indexOf(focus.stepped) + 1;
    // The first press goes to the first one under the top of the screen.
    if (!focus.stepped || !focus.stepped.isConnected) {
      next = Math.max(0, stops.findIndex((el) => !vp || el.getBoundingClientRect().top >= vp.top));
    }
    const stop = stops[next % stops.length];
    focus.stepped = stop;
    focus.hold = null;
    const pane = state.primaryPane;
    const rect = stop.getBoundingClientRect();
    if (vp) pane.scrollTop += rect.top - vp.top - Math.max(COLUMN_HEAD, (pane.clientHeight - rect.height) / 2);
    return stops.length - 1 - (next % stops.length);
  }

  // The copy of a block that a page shows, the preferred pane's first.
  function tableCopyOnPage(anchorId, prefer) {
    const copies = [[state.article, state.primaryPane], [state.secondaryArticle, state.secondaryPane]];
    if (prefer === 'right') copies.reverse();
    let first = null;
    for (const [article, viewport] of copies) {
      const el = article && getArticleAnchorById(article, anchorId);
      if (!el) continue;
      first = first || el;
      if (viewport && elementIsShown(el, viewport.getBoundingClientRect())) return el;
    }
    return first;
  }

  // Runs wherever the spread would align its pages (syncSecondaryPane): after
  // every render and every change to what rests under a block.
  function syncTableFocus() {
    const focus = state.tableFocus;
    if (!focus || !fullView) return;
    const table = getAnchorElement({ id: focus.anchorId });
    // Gone from the page: deleted, or a sent edit's box stands in for it.
    if (!table || table.tagName !== 'TABLE') { exitTableFocus(); return; }
    state.primaryPane.style.height = '';
    state.secondaryPane.style.height = '';
    fullView.setColumns(table.rows[0] ? table.rows[0].cells.length : 1);
    syncCellGaps(); // each open cell's notes, under its row
    seatCardInTableFocus(); // the table reflowed under it
    syncWaiting();
    syncWaitingCellMarks();
    // A composer that closed took the keyboard with it; the prompt it would
    // go back to is under the table.
    const active = document.activeElement;
    if (!active || active === document.body) {
      focusViewer();
    }
    checkUnseenSoon();
  }

  // A refresh renumbers the blocks: a block's place in the new document (a
  // full-screen table's, the block the column is at), or null when the
  // agent's write left nothing there.
  function anchorAfterRefresh(anchorId, previousDoc, nextDoc, oldSource, newSource) {
    const oldAnchors = (previousDoc && Array.isArray(previousDoc.anchors)) ? previousDoc.anchors : [];
    const old = oldAnchors.find((anchor) => anchor && anchor.id === anchorId);
    const nextAnchors = (nextDoc && Array.isArray(nextDoc.anchors)) ? nextDoc.anchors : [];
    if (!old) return null;
    const opcodes = getLineDiffOpcodes(oldSource, newSource);
    const next = mapIntactAnchors([old], nextAnchors, opcodes).get(old.id)
      || findReplacementAnchor(old, nextAnchors, opcodes);
    return next ? next.id : null;
  }

  // Taken up inside the rebuild that puts the new ids on the page, so the
  // view's rules never name a block of the old document by a new id.
  function adoptTableFocusAnchor() {
    const focus = state.tableFocus;
    if (!focus || !focus.nextAnchorId) return;
    focus.anchorId = focus.nextAnchorId;
    focus.nextAnchorId = null;
    fullView.retarget(focus.anchorId);
  }

  // What the open composer is about, full screen: the cell a selection
  // starts in through the one it ends in; for a comment on the whole table,
  // the top of what is on screen. In the window's coordinates.
  function tableFocusCardAnchor(active) {
    const { target, targetKind, selectionStart, selectionEnd } = active;
    if (isMarkdownSelectionKind(targetKind) && selectionEnd > selectionStart) {
      const first = cellOfOffset(target, selectionStart);
      const last = cellOfOffset(target, selectionEnd - 1) || first;
      if (first && last) {
        const a = first.getBoundingClientRect();
        const b = last.getBoundingClientRect();
        return {
          left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
          top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom),
        };
      }
    }
    const vp = viewportRectOf(state.primaryPane);
    const table = focusedTable();
    const head = table && table.tHead ? table.tHead.getBoundingClientRect() : null;
    const line = vp ? Math.max(vp.top, head ? head.bottom : vp.top) : 0;
    const left = (vp ? vp.left : 0) + 16;
    return { left, right: left, top: line, bottom: line, whole: true };
  }

  // The cell holding the character at `offset` of a table's text.
  function cellOfOffset(table, offset) {
    const position = getTextPositionWithin(table, offset);
    const node = position && position.node;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return el && el.closest ? el.closest('td, th') : null;
  }

  // The composer of a comment on the whole table, which has no row to open
  // under: a floating box at the top of what is on screen, with a grip. (The
  // sides are for a box beside a cell, which this placed until a cell's
  // composer went into the gap under its row; a selection across cells goes
  // under the row of its first.) It is laid in the table's own scrolling
  // content, and goes where the table goes. reveal: bring it on screen (it
  // opened, or is being typed in).
  const TABLE_FOCUS_CARD_GAP = 6;
  function seatCardInTableFocus({ opening = false, reveal = false, dragging = false } = {}) {
    const active = state.activeCard;
    if (!active || !state.tableFocus || !state.article || !active.card.isConnected) return;
    const { card } = active;
    if (card.classList.contains('md-in-gap')) return; // a cell's: laid under its row (syncCellGaps)
    const pane = state.primaryPane;
    const vp = viewportRectOf(pane);
    if (!vp) return;
    const gap = TABLE_FOCUS_CARD_GAP;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    let base = state.article.getBoundingClientRect();
    // A comment on the whole table has no cell to follow: it keeps the place
    // it opened at.
    if (!active.anchorAt || !active.anchorAt.whole) {
      const at = tableFocusCardAnchor(active);
      active.anchorAt = {
        left: at.left - base.left, right: at.right - base.left,
        top: at.top - base.top, bottom: at.bottom - base.top, whole: !!at.whole,
      };
    }
    const anchor = active.anchorAt;
    const onScreen = () => ({
      left: base.left + anchor.left, right: base.left + anchor.right,
      top: base.top + anchor.top, bottom: base.top + anchor.bottom,
      height: Math.max(1, anchor.bottom - anchor.top),
    });
    if (opening && reveal) {
      // The cell first (a queued comment may reopen far from what is on
      // screen): the side is then chosen for where it came to rest.
      revealInFullView(onScreen());
      base = state.article.getBoundingClientRect();
    }
    if (!active.side) {
      const at = onScreen();
      const table = focusedTable();
      const head = table && table.tHead ? table.tHead.getBoundingClientRect() : null;
      const room = {
        left: vp.left + gap, right: vp.left + pane.clientWidth - gap,
        top: (head ? Math.max(vp.top, head.bottom) : vp.top) + gap, bottom: vp.top + pane.clientHeight - gap,
      };
      if (anchor.whole) active.side = 'below';
      else if (at.right + gap + width <= room.right) active.side = 'right';
      else if (at.left - gap - width >= room.left) active.side = 'left';
      else if (at.bottom + gap + height <= room.bottom || at.top - gap - height < room.top) active.side = 'below';
      else active.side = 'above';
      // Beside a cell near the foot of the screen it starts higher, by as
      // much as keeps it whole.
      active.lift = active.side === 'right' || active.side === 'left'
        ? Math.max(0, Math.min(at.top + height - room.bottom, at.top - room.top))
        : 0;
    }
    const seat = {
      right: [anchor.right + gap, anchor.top - active.lift],
      left: [anchor.left - gap - width, anchor.top - active.lift],
      above: [anchor.left, anchor.top - gap - height],
      below: [anchor.left, anchor.bottom + gap],
    }[active.side];
    const left = Math.max(8, Math.min(seat[0] + (active.dragX || 0), state.article.offsetWidth - width - 8));
    const top = Math.max(0, seat[1] + (active.dragY || 0));
    if (dragging) {
      // Pulled past an edge it stops there, and comes back at the first move the other way.
      active.dragX = left - seat[0];
      active.dragY = top - seat[1];
    }
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.floor(top)}px`; // down, so a box lifted to fit does fit
    if (reveal) revealInFullView(card.getBoundingClientRect());
  }

  // In a table, a cell with something of yours waiting on it wears a
  // spreadsheet's mark in its corner, on the page and full screen: yellowish
  // for what is yours to act on (a queued comment on the cell, an unsent
  // edit of it, a thread the agent has asked back on), gray for what is sent
  // and the agent's to answer (markSentCell). It says the comment, or the
  // edit's note, to a resting pointer. The mark is all that shows of it at
  // rest, and a click on the cell opens it under the cell's row
  // (syncCellGaps).
  function syncWaitingCellMarks() {
    if (!state.scroll) return;
    for (const cell of state.scroll.querySelectorAll('.md-cell-waiting, [data-md-cell-says]')) {
      cell.classList.remove('md-cell-waiting');
      if (cell.hasAttribute('data-md-cell-says')) cell.removeAttribute('title');
      cell.removeAttribute('data-md-cell-says');
    }
    const said = new Map(); // cell → what it says, the queued first
    const say = (cell, words) => {
      const text = String(words || '').trim();
      if (text) said.set(cell, (said.get(cell) || []).concat(text));
    };
    const queue = (cell, words) => {
      if (!cell) return;
      cell.classList.add('md-cell-waiting');
      say(cell, words);
    };
    const tables = (anchorId) => getAnchorElementsById(anchorId).filter((el) => el.tagName === 'TABLE');
    for (const comment of state.queuedComments) {
      for (const table of tables(comment.anchorId)) queue(waitingCellOf(comment, table), comment.comment);
    }
    for (const ov of state.blockOverlays.values()) {
      if (!ov.cell) continue;
      for (const table of tables(ov.anchorId)) queue(cellAt(table, ov.cell), ov.note);
    }
    for (const cell of state.scroll.querySelectorAll('.md-cell-sent')) say(cell, cell.dataset.mdSentSays);
    for (const [cell, lines] of said) {
      cell.title = lines.join('\n');
      cell.setAttribute('data-md-cell-says', '');
    }
  }

  function waitingCellOf(comment, table) {
    if (!table || table.tagName !== 'TABLE' || !isOneBlockSelection(comment)
      || String(comment.anchorId) !== table.getAttribute('data-md-anchor-id')) return null;
    // From its place in the source's text: words being typed into a cell
    // before it move the text as drawn, and its drawn offsets are only put
    // right at the next render.
    const drawn = Number.isFinite(comment.sourceStart)
      ? spanAcrossReadings(table, comment.sourceStart, comment.sourceEnd, 'source', 'drawn')
      : null;
    return cellOfOffset(table, drawn ? drawn.start : comment.selectionStart);
  }

  // The queued comment a click on `cell` opens for typing: the one waiting
  // on it, when nothing else is on the cell.
  function soleWaitingCommentAt(table, cell) {
    if (!table || table.tagName !== 'TABLE' || !cell || !table.contains(cell)) return null;
    const notes = cellNotes(table, cell);
    if (notes.length !== 1 || !notes[0].classList.contains('md-queued-comment-mark')) return null;
    return state.queuedComments.find((comment) => comment.card === notes[0] || comment.cardCounterpart === notes[0]) || null;
  }

  // Its composer opens in the copy of the table that was clicked.
  function openWaitingComment(comment, table) {
    const article = table.closest('.md-viewer-body');
    const mark = [comment.card, comment.cardCounterpart].find((el) => el && article && article.contains(el)) || null;
    return openQueuedMarkdownCommentForEdit(comment, mark);
  }

  // ── A cell's notes open under its row ──────────────────────────────────
  // A table is one block, and what is said about a block rests after it. In
  // a table that is after its last row, screens from the cell it is about,
  // and no arrangement of a list down there puts it any nearer. So what is
  // about one cell (a queued comment, an edit's note, a sent thread, the
  // composer) is shown at that cell or not at all. At rest the cell's corner
  // mark is all there is of it. Opened, the row under the cell parts from the
  // next one and the notes lie in the gap, from the cell's column: the table
  // keeps its grid, nothing is covered, and several cells can be open at
  // once.
  //
  // In the document the notes stay where every hand puts them, in the one
  // chain after the block; each is stamped with its cell (data-md-cell), and
  // the pass below either hides it or lays it over the gap: the row's cells
  // are padded by the notes' height (a row of the table's own would put the
  // notes' words into the table's text, which every offset here counts), a
  // band covers that padding from edge to edge, and the notes are placed on
  // the band. A cell is open while it is in state.cellGaps (opened by hand),
  // while a card on it stands by itself (the agent has asked back), and
  // while its composer or a reply on it is being typed.
  //
  // On the page both copies of a table are laid alike, since the right page
  // is the other copy a page further on: every open cell is open in both,
  // and the open composer's blank in the other copy lies in the same gap. A
  // card in a gap is kept whole on a page as one under a block is, by a lead
  // inside the gap in place of a spacer in the flow (seatKeepBoxesBelowTop).
  const CELL_GAP = { top: 10, between: 4, bottom: 10, width: 480, min: 260, gutter: 26 };
  const CELL_GAP_STALE = '.md-in-gap, .md-gap-shut, tr.md-row-gap, .md-cell-gap-layer';
  let cellGapObserver = null;
  let cellGapRaf = 0;
  let cellGapWait = 0;            // a pass put off (below)
  let cellGapRun = 0;             // the observer's passes in a row
  let cellGapIdle = 0;
  const cellGapSizes = new Map(); // what the last pass laid out, by element
  let cellGapLaid = [];           // the last pass: each article with its open cells
  let cellGapWatched = [];

  function stampCell(el, table, cell) {
    if (!el) return el;
    const index = table && table.tagName === 'TABLE' && cell && /^T[DH]$/.test(cell.tagName)
      ? cellIndexOf(table, cell) : null;
    if (index) el.setAttribute('data-md-cell', `${index.row},${index.col}`);
    else el.removeAttribute('data-md-cell');
    return el;
  }

  // A thread's row or card, stamped with the cell it is about. A card that
  // stands by itself holds its cell open; one opened by hand does not.
  function stampThreadCell(el, thread, table, cell) {
    stampCell(el, table, cell);
    if (!el || !el.hasAttribute('data-md-cell')) return el;
    if (el.classList.contains('md-thread-card') && !openedByHand(thread)) el.setAttribute('data-md-cell-pin', '');
    return el;
  }

  // The cell a stamped note is about: its table's anchor id, its place, and
  // the key the open cells are kept by (an edit's own key).
  function noteCell(note) {
    const at = /^(\d+),(\d+)$/.exec((note && note.getAttribute && note.getAttribute('data-md-cell')) || '');
    const anchorId = at ? (note.getAttribute('data-md-comment-anchor-id') || note.dataset.mdHunkKey || '') : '';
    if (!anchorId) return null;
    const index = { row: Number(at[1]), col: Number(at[2]) };
    return { anchorId, ...index, key: editKey(anchorId, index) };
  }

  // The cell the open composer is about, or null for one on a whole table.
  function activeCardCell(active) {
    const { target, targetKind, selectionStart, selectionEnd } = active;
    if (!target || target.tagName !== 'TABLE' || !isMarkdownSelectionKind(targetKind)) return null;
    if (!(selectionEnd > selectionStart) || (active.endAnchorId && active.endAnchorId !== active.anchorId)) return null;
    return cellOfOffset(target, selectionStart);
  }

  // Queued comments and the composer are put under their block by code that
  // knows nothing of cells, and words typed into a cell move a comment's
  // place in the table's text: their stamps are read afresh each pass.
  function stampWaitingNotes() {
    for (const comment of state.queuedComments) {
      for (const mark of [comment.card, comment.cardCounterpart]) {
        if (!mark || !mark.isConnected) continue;
        const article = mark.closest('.md-viewer-body');
        const table = article ? getArticleAnchorById(article, comment.anchorId) : null;
        stampCell(mark, table, table ? waitingCellOf(comment, table) : null);
      }
    }
    // The composer, and its blank in the other copy, each by its own copy
    // of the table.
    const active = state.activeCard;
    if (active && active.card && active.card.isConnected) {
      const cell = activeCardCell(active);
      const index = cell ? cellIndexOf(active.target, cell) : null;
      for (const el of [active.card, active.placeholder]) {
        if (!el || !el.isConnected) continue;
        const article = el.closest('.md-viewer-body');
        const table = index && article ? getArticleAnchorById(article, getAnchorIdForTarget(active.target)) : null;
        stampCell(el, table, table ? cellAt(table, index) : null);
      }
    }
  }

  // The tables whose cells' notes open under their rows: full screen, the
  // table shown; on the page, every table with a note on a cell, in both
  // copies; in the column, in the one copy it shows.
  function cellGapTablesIn(article) {
    if (state.tableFocus) {
      const table = article === state.article ? focusedTable() : null;
      return table && table.tagName === 'TABLE' ? [table] : [];
    }
    if (state.columnFocus && article !== state.article) return [];
    const tables = new Set();
    for (const note of article.querySelectorAll('[data-md-cell]')) {
      const at = noteCell(note);
      const table = at ? getArticleAnchorById(article, at.anchorId) : null;
      if (table && table.tagName === 'TABLE') tables.add(table);
    }
    return Array.from(tables);
  }

  // The room left above a card in its gap so that it begins on the next
  // page; none full screen, which has no pages.
  function cellGapLead(note) {
    if (fullViewState() || !note.matches(KEEP_SELECTOR)) return 0;
    return state.keepSpacerByKey.get(keepKeyOf(note)) || 0;
  }

  function clearGapSeat(note) {
    for (const name of ['left', 'top', 'width']) note.style.removeProperty(name);
  }

  function syncCellGaps() {
    if (!state.scroll || !state.article) return;
    stampWaitingNotes();
    // The open composer's own copy first: its blank in the other copy takes
    // its height from it.
    const articles = [state.article, state.secondaryArticle].filter(Boolean);
    const active = state.activeCard;
    if (active && active.card && articles[1] && articles[1].contains(active.card)) articles.reverse();
    const tablesIn = new Map(articles.map((article) => [article, cellGapTablesIn(article)]));
    if (!articles.some((article) => tablesIn.get(article).length) && !state.scroll.querySelector(CELL_GAP_STALE)) {
      cellGapLaid = [];
      return;
    }
    // A reply being typed holds its card's cell open, in both copies.
    const replying = state.threadReply && state.threadReply.card ? keepKeyOf(state.threadReply.card) : '';
    const watched = [];
    cellGapLaid = [];
    for (const article of articles) {
      const managed = new Set();
      const stacks = [];
      for (const table of tablesIn.get(article)) {
        const id = getAnchorIdForTarget(table);
        const byCell = new Map();
        for (const note of article.querySelectorAll('[data-md-cell]')) {
          const at = noteCell(note);
          if (!at || at.anchorId !== id) continue;
          if (!byCell.has(at.key)) byCell.set(at.key, { ...at, table, notes: [] });
          byCell.get(at.key).notes.push(note);
        }
        for (const stack of byCell.values()) {
          stack.cell = cellAt(table, stack);
          const held = stack.notes.some((note) => note.hasAttribute('data-md-cell-pin')
            || note.matches('.md-comment-card, .md-comment-card-spacer')
            || (replying && keepKeyOf(note) === replying));
          stack.open = !!stack.cell && (held || state.cellGaps.has(stack.key));
          for (const note of stack.notes) {
            managed.add(note);
            note.classList.toggle('md-gap-shut', !stack.open);
            note.classList.toggle('md-in-gap', stack.open);
            if (!stack.open) clearGapSeat(note);
          }
          if (stack.open) stacks.push(stack);
        }
        watched.push(table);
      }
      // A note that is no cell's any more (its table left full screen, its
      // comment now spans cells) goes back under its block.
      for (const note of article.querySelectorAll('.md-in-gap, .md-gap-shut')) {
        if (managed.has(note)) continue;
        note.classList.remove('md-in-gap', 'md-gap-shut');
        clearGapSeat(note);
      }
      layoutCellGaps(article, stacks);
      cellGapLaid.push({ article, stacks });
      for (const stack of stacks) watched.push(...stack.notes);
      // On the page the notes are placed from the article's own top, and
      // whatever grows above the table moves the table from under them.
      if (stacks.length && !state.tableFocus) watched.push(article);
      syncActiveCommentPlaceholder();
    }
    cellGapWatched = watched;
    watchCellGaps(watched);
  }

  // Lay the open cells again as the last pass found them: a card's lead has
  // changed.
  function relayCellGaps() {
    for (const { article, stacks } of cellGapLaid) layoutCellGaps(article, stacks);
    watchCellGaps(cellGapWatched);
  }

  // The box of a cell's notes: from the cell's left edge rightward, its
  // first word under the cell's first; where the table ends too soon for a
  // width that reads well, from the cell's right edge leftward; where
  // neither side has that width, on the side with more. One edge of it is
  // always an edge of the cell's column.
  function cellGapSpan(cell, table) {
    const want = Math.min(CELL_GAP.width, table.width);
    if (cell.left + want <= table.right + 0.5) return { left: cell.left, width: want, flipped: false };
    if (cell.right - want >= table.left - 0.5) return { left: cell.right - want, width: want, flipped: true };
    const right = table.right - cell.left;
    const left = cell.right - table.left;
    if (Math.max(right, left) < CELL_GAP.min) {
      return { left: Math.max(table.left, Math.min(cell.left, table.right - want)), width: want, flipped: false };
    }
    return right >= left
      ? { left: cell.left, width: right, flipped: false }
      : { left: table.left, width: left, flipped: true };
  }

  function layoutCellGaps(article, stacks) {
    for (const layer of article.querySelectorAll(':scope > .md-cell-gap-layer')) layer.remove();
    stacks.sort((a, b) => a.row - b.row || a.col - b.col);
    const rows = new Map(); // a row → the open cells in it, left to right
    for (const stack of stacks) {
      const tr = stack.cell.parentElement;
      if (!rows.has(tr)) rows.set(tr, []);
      rows.get(tr).push(stack);
    }
    for (const tr of article.querySelectorAll('tr.md-row-gap')) {
      if (rows.has(tr)) continue;
      tr.classList.remove('md-row-gap');
      tr.style.removeProperty('--md-row-gap');
    }
    if (!rows.size) return;
    // Widths first, since a note's height follows from its width; then each
    // row's gap from its notes' heights. A gap can bring a scrollbar in or
    // take it out, which narrows or widens the table and moves its columns:
    // the second round places the notes by the columns as they then are.
    let origin = article.getBoundingClientRect();
    for (let round = 0; round < 2; round += 1) {
      const widthWas = stacks[0].table.getBoundingClientRect().width;
      origin = article.getBoundingClientRect();
      for (const stack of stacks) {
        const span = cellGapSpan(stack.cell.getBoundingClientRect(), stack.table.getBoundingClientRect());
        Object.assign(stack, span);
        for (const note of stack.notes) {
          note.style.left = `${Math.round(span.left - origin.left - article.clientLeft)}px`;
          note.style.width = `${Math.max(0, Math.round(span.width - CELL_GAP.gutter))}px`;
        }
      }
      for (const [tr, list] of rows) {
        let gap = 0;
        for (const stack of list) {
          stack.offset = gap + CELL_GAP.top;
          let height = 0;
          stack.tops = stack.notes.map((note) => {
            const top = height + cellGapLead(note);
            height = top + note.offsetHeight + CELL_GAP.between;
            return top;
          });
          gap = stack.offset + Math.max(0, height - CELL_GAP.between);
        }
        gap += CELL_GAP.bottom;
        tr.classList.add('md-row-gap');
        tr.style.setProperty('--md-row-gap', `${gap}px`);
        list.gap = gap;
      }
      if (Math.abs(stacks[0].table.getBoundingClientRect().width - widthWas) < 0.5) break;
    }
    // The rows are where their gaps put them: now the notes go on the gaps.
    const layer = document.createElement('div');
    layer.className = 'md-cell-gap-layer';
    origin = article.getBoundingClientRect();
    const x = (value) => Math.round(value - origin.left - article.clientLeft);
    const y = (value) => Math.round(value - origin.top - article.clientTop);
    const part = (className, left, top) => {
      const el = document.createElement(className === 'md-cell-gap-close' ? 'button' : 'div');
      el.className = className;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      layer.appendChild(el);
      return el;
    };
    for (const [tr, list] of rows) {
      const row = tr.getBoundingClientRect();
      const table = list[0].table.getBoundingClientRect();
      const edge = parseFloat(window.getComputedStyle(list[0].cell).borderBottomWidth) || 0;
      const bandTop = row.bottom - edge - list.gap;
      const band = part('md-cell-gap-band', x(table.left), y(bandTop));
      band.style.width = `${Math.round(table.width)}px`;
      band.style.height = `${Math.round(list.gap)}px`;
      for (const stack of list) {
        stack.notes.forEach((note, i) => { note.style.top = `${y(bandTop + stack.offset + stack.tops[i])}px`; });
        // The composer's blank in the other copy is room, with nothing to point at or close.
        if (stack.notes.every((note) => note.classList.contains('md-comment-card-spacer'))) continue;
        const top = bandTop + stack.offset + stack.tops[0];
        const cell = stack.cell.getBoundingClientRect();
        // The notch is the first note's own corner turned up at the cell. A
        // card led onto the next page is no longer under its cell, and has
        // none.
        if (!(stack.tops[0] > 0.5)) {
          const reach = Math.min(cell.width / 2, 26);
          const notchAt = stack.flipped ? Math.min(cell.right - reach, stack.left + stack.width - CELL_GAP.gutter - 12) : cell.left + reach;
          const notch = part('md-cell-gap-notch', x(notchAt) - 4, y(top) - 4);
          const first = stack.notes[0] ? window.getComputedStyle(stack.notes[0]) : null;
          if (first && first.backgroundColor && first.backgroundColor !== 'rgba(0, 0, 0, 0)') notch.style.backgroundColor = first.backgroundColor;
          if (first && first.borderTopColor) notch.style.borderColor = first.borderTopColor;
        }
        const close = part('md-cell-gap-close', x(stack.left + stack.width) - 21, y(top) + 1);
        close.type = 'button';
        close.textContent = '×';
        close.title = 'Close (Esc)';
        close.setAttribute('aria-label', 'Close this cell\'s notes');
        close.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); });
        close.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          closeCellNotes([stack.key]);
        });
      }
    }
    article.appendChild(layer);
  }

  // A note grows as it is typed in, a card unfolds, the table reflows as a
  // cell above takes a word: whatever moves a row or resizes a note lays the
  // gaps again. An observer told of an element reports it once whether or
  // not it changed, so only a size the last pass did not lay out counts.
  function watchCellGaps(elements) {
    cellGapSizes.clear();
    const size = (el) => `${el.offsetWidth}x${el.offsetHeight}`;
    for (const el of elements) cellGapSizes.set(el, size(el));
    if (typeof ResizeObserver !== 'function') return;
    if (!cellGapObserver) {
      cellGapObserver = new ResizeObserver((entries) => {
        if (cellGapRaf || cellGapWait
          || !entries.some(({ target }) => cellGapSizes.has(target) && cellGapSizes.get(target) !== size(target))) return;
        const pass = () => {
          cellGapRaf = 0;
          cellGapWait = 0;
          // On the page a gap that grew moves the page's end: the pages are aligned again.
          if (state.tableFocus) syncCellGaps();
          else syncSecondaryPane();
        };
        // Two passes that undo each other (a fit and a seat that move one
        // another) would otherwise take every frame: past a few in a row,
        // the next one waits.
        cellGapRun += 1;
        clearTimeout(cellGapIdle);
        cellGapIdle = setTimeout(() => { cellGapRun = 0; }, 400);
        if (cellGapRun > 6) cellGapWait = setTimeout(pass, 250);
        else cellGapRaf = requestAnimationFrame(pass);
      });
    }
    cellGapObserver.disconnect();
    for (const el of elements) cellGapObserver.observe(el);
  }

  // Where `block` is on the column's screen now; the function returned
  // scrolls it back there after what is above it has moved.
  function holdBlockInColumn(block) {
    const id = block && state.article && state.article.contains(block) ? getAnchorIdForTarget(block) : '';
    if (!id) return null;
    const top = block.getBoundingClientRect().top;
    return () => {
      const now = state.columnFocus ? getAnchorElement({ id }) : null;
      const moved = now ? now.getBoundingClientRect().top - top : 0;
      if (Math.abs(moved) > 0.5) state.primaryPane.scrollTop += moved;
    };
  }

  // Where the cell under `node` is on screen now; the function returned
  // scrolls it back there after rows above it have moved.
  function holdCellInTableFocus(node) {
    const table = focusedTable();
    const at = table ? cellIndexOf(table, cellOf(node, table)) : null;
    if (!at) return null;
    const top = cellAt(table, at).getBoundingClientRect().top;
    return () => {
      const now = state.tableFocus ? cellAt(focusedTable(), at) : null;
      const moved = now ? now.getBoundingClientRect().top - top : 0;
      if (Math.abs(moved) > 0.5) state.primaryPane.scrollTop += moved;
    };
  }

  // The notes stamped with a cell, in its table's own article.
  function cellNotes(table, cell) {
    const index = cellIndexOf(table, cell);
    const article = table && table.closest ? table.closest('.md-viewer-body') : null;
    if (!index || !article) return [];
    const id = getAnchorIdForTarget(table);
    return Array.from(article.querySelectorAll(`[data-md-cell="${index.row},${index.col}"]:not(.md-comment-card-spacer)`))
      .filter((note) => { const at = noteCell(note); return !!at && at.anchorId === id; });
  }

  function threadOfNote(note) {
    const key = keepKeyOf(note);
    const threads = state.threadStore && Array.isArray(state.threadStore.threads) ? state.threadStore.threads : [];
    return key.startsWith('thread:') ? threads.find((thread) => thread && `thread:${thread.id}` === key) || null : null;
  }

  // Open what is on a cell under its row; false when nothing is on it. One
  // sent thread alone opens as its card, since a row of one line would only
  // have to be clicked again; with several, each rests as its line.
  function openCellNotes(table, cell) {
    const index = cellIndexOf(table, cell);
    const notes = cellNotes(table, cell).filter((note) => !note.classList.contains('md-comment-card'));
    if (!index || !notes.length) return false;
    state.cellGaps.add(editKey(getAnchorIdForTarget(table), index));
    const lone = notes.length === 1 ? threadOfNote(notes[0]) : null;
    if (lone && !openThreadShowsCard(lone)) {
      applyThreadFold(() => setThreadCardOpen(lone, true));
    } else {
      syncSecondaryPane();
    }
    return true;
  }

  // Close cells' notes: the cells opened by hand, and on them the cards that
  // stood by themselves, folded as a click on each would fold it. What is
  // being typed on one rests first, as a click elsewhere would leave it.
  function closeCellNotes(keys) {
    const closing = new Set(keys);
    if (!closing.size) return false;
    const notes = Array.from(state.scroll.querySelectorAll('[data-md-cell]'))
      .filter((note) => { const at = noteCell(note); return !!at && closing.has(at.key); });
    if (state.activeCard && notes.includes(state.activeCard.card)) settleActiveCardForClick();
    applyThreadFold(() => {
      for (const key of closing) state.cellGaps.delete(key);
      for (const note of notes) {
        const thread = note.classList.contains('md-thread-card') ? threadOfNote(note) : null;
        if (thread) setThreadCardOpen(thread, false);
      }
    });
    if (fullViewState()) focusViewer();
    return true;
  }

  // The cells opened by hand on the table that is full screen.
  function openCellKeysInTableFocus() {
    const focus = state.tableFocus;
    return focus ? Array.from(state.cellGaps).filter((key) => key.startsWith(`${focus.anchorId}#`)) : [];
  }

  // What the bubble covers cannot be scrolled out from under it, since it
  // moves with the table: the grip pulls it off, as the terminal's does.
  function buildCardGrip(card) {
    const grip = document.createElement('div');
    grip.className = 'md-card-grip';
    grip.title = 'Drag to move';
    grip.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault(); // the textarea keeps the keyboard
      event.stopPropagation();
      const active = state.activeCard;
      if (!active || active.card !== card) return;
      const from = { x: event.clientX - (active.dragX || 0), y: event.clientY - (active.dragY || 0) };
      const onMove = (move) => {
        move.preventDefault();
        if (state.activeCard !== active) return;
        active.dragX = move.clientX - from.x;
        active.dragY = move.clientY - from.y;
        seatCardInTableFocus({ dragging: true });
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    });
    for (const type of ['click', 'dblclick']) grip.addEventListener(type, (event) => event.stopPropagation());
    return grip;
  }

  // The bar's count of what is yours to act on: what a Send would take. At
  // rest each is a corner mark on its cell or a row under its block, and
  // most of a long table or document is off screen. What the agent asks is
  // in the terminal.
  function waitingHere() {
    const unplacedEdits = state.unplacedDrafts
      .filter((t) => parseEditEnvelope(String((t.messages[0] && t.messages[0].body) || ''))).length;
    return {
      comments: state.queuedComments.length + state.unplacedDrafts.length - unplacedEdits,
      edits: state.blockOverlays.size + unplacedEdits,
      replies: restingReplyDrafts().length,
    };
  }
  // With the comments waiting on the terminal, which a Send takes too.
  const waitingCounts = () => ({ ...waitingHere(), ...countsOnTerminal(terminalState()) });

  function syncWaiting() {
    waitingChanged();
    const counts = waitingCounts();
    if (state.waitingInBand) state.waitingInBand.set(counts);
    if (!fullViewState() || !fullView) return;
    fullView.setPending(counts);
  }

  // All that is unsent in the document: what is counted, and the words of an
  // open composer or edit, which a Send takes too.
  function unsentHere() {
    const reply = state.threadReply;
    return unsentCount(waitingHere())
      + (getActiveMarkdownCommentText() ? 1 : 0)
      + (reply && reply.composer.textarea.value.trim() ? 1 : 0)
      + (state.editing && !state.blockOverlays.has(state.editing.key) ? 1 : 0);
  }
  // What the bar's Discard takes back.
  const discardCount = () => unsentHere() + terminalState().comments;

  // alone: the document's only.
  function discardWaiting({ alone = false } = {}) {
    closeThreadReply({ render: false, discard: true });
    closeActiveCard();
    revertBlockEditor();
    clearQueuedMarkdownComments();
    state.blockOverlays = new Map();
    for (const { threadId } of restingReplyDrafts({ except: null })) {
      state.replyDrafts.delete(threadId);
      state.replyStartedAt.delete(threadId);
    }
    state.unplacedDrafts = [];
    reapplyEditDecorations();
    applyPendingMarkdownRefreshIfReady();
    syncDrafts();
    scheduleThreadLayerRender();
    if (!alone && terminalComments && typeof terminalComments.discard === 'function') terminalComments.discard();
    syncWaiting();
  }

  // The count's press: the next cell with something yours to act on (the
  // yellowish corners) opens as a click on it would, in the table's order
  // from the cell last opened, round and round.
  function openNextWaitingInTableFocus() {
    const focus = state.tableFocus;
    if (!focus) return -1;
    const active = state.activeCard;
    const selection = state.activeSelection;
    const table = focusedTable();
    const from = (active && table && active.target === table && cellIndexOf(table, activeCardCell(active)))
      || (selection && selection.cell && state.activeTarget === table ? selection.cell : null)
      || focus.stepped || null;
    // What is being typed rests first, as a click on the next cell would leave it.
    if (state.editing) commitBlockEditor();
    settleActiveCardForClick();
    const now = focusedTable();
    if (!now || now.tagName !== 'TABLE') return -1;
    const cells = Array.from(now.querySelectorAll('.md-cell-waiting'));
    if (!cells.length) return -1;
    const last = from ? cells.indexOf(cellAt(now, from)) : -1;
    const next = cells[(last + 1) % cells.length];
    const at = cellIndexOf(now, next);
    // How many come after it, in the table's order (stepWaiting).
    const left = cells.length - 1 - cells.indexOf(next);
    focus.stepped = at;
    clearActiveTarget();
    const waiting = soleWaitingCommentAt(now, next);
    if (waiting && openWaitingComment(waiting, now)) return left;
    if (openCellNotes(now, next)) {
      const again = cellAt(focusedTable(), at);
      const first = again ? cellNotes(focusedTable(), again)[0] : null;
      if (first) { revealCellGapInFullView(first); return left; }
    }
    const shown = cellAt(focusedTable(), at);
    if (shown) revealInFullView(shown.getBoundingClientRect());
    return left;
  }

  // What the view's bar says of the terminal in the view (renderer.js,
  // terminalStateForView): nothing, where no terminal is.
  function terminalState() {
    let said = null;
    try { said = terminalComments && typeof terminalComments.state === 'function' ? terminalComments.state() : null; } catch {}
    return said || { comments: 0 };
  }

  // The count's press: through what waits in the document, in its order,
  // and then through the comments waiting on the terminal in the view, each
  // opened where it is, round and round.
  function nextWaiting() {
    band.show();
    setTimeout(stepWaiting, SHOWN_MS);
  }
  function stepWaiting() {
    const view = state.tableFocus || state.columnFocus || state.pagesStep || (state.pagesStep = {});
    const terminal = terminalState();
    const canStep = terminal.comments > 0 && terminalComments && typeof terminalComments.next === 'function';
    const stepTerminal = () => {
      if (!(view.terminalLeft > 0)) view.terminalLeft = terminal.comments;
      view.terminalLeft -= 1;
      const uncovering = view === state.pagesStep && band.isFull();
      if (uncovering) band.pagesSplit();
      terminalComments.next({ uncovering });
    };
    if (canStep && view.terminalLeft > 0) { stepTerminal(); return; }
    const left = state.tableFocus ? openNextWaitingInTableFocus()
      : state.columnFocus ? goToNextWaitingInColumn() : goToNextWaitingInPages();
    if (!canStep) return;
    // Nothing of the document's waits: the terminal's at once. Its last one
    // gone to: the terminal's are next.
    if (left < 0) stepTerminal();
    else if (left === 0) view.terminalLeft = terminal.comments;
  }

  // The bar's Send is the page-wide one (the chord's): everything waiting,
  // with the open composer's words or the open edit.
  function sendFromBar({ toPrompt = false } = {}) {
    if (state.activeCard) return submitComment({ toPrompt });
    if (state.threadReply) collapseThreadReply();
    if (state.editing) commitBlockEditor();
    // Nothing of the document's waits: the comments on the terminal go by
    // themselves. With the document's they go in its message
    // (renderer.js, submitMarkdownThreadsWithTerminal).
    if (!pendingBatchCount() && terminalState().comments > 0 && typeof terminalComments.send === 'function') {
      return terminalComments.send({ toPrompt });
    }
    return sendEditBatch({ toPrompt });
  }

  // A Send made elsewhere: how it went, 'sent' or 'failed', which was said here.
  async function sendWaiting({ toPrompt = false } = {}) {
    if (state.threadReply) collapseThreadReply();
    if (state.editing) commitBlockEditor();
    return (await sendEditBatch({ toPrompt })) ? 'sent' : 'failed';
  }

  // Scroll the full-screen view until `rect` (a cell's words, the caret, a
  // composer) is clear of a table's header row above and of `dock` (the
  // composer or the edit's note) below. onlyUnderDock: move only for
  // something the dock covers, not for something the reader scrolled away
  // from.
  function revealInFullView(rect, dock, { onlyUnderDock = false } = {}) {
    const pane = state.primaryPane;
    const vp = viewportRectOf(pane);
    if (!rect || !vp || !(rect.height > 0)) return;
    const table = focusedTable();
    const head = table && table.tHead ? table.tHead.getBoundingClientRect() : null;
    const inHead = !!head && rect.top >= head.top - 1 && rect.bottom <= head.bottom + 1;
    const top = (head && !inHead ? Math.max(vp.top, head.bottom) : vp.top) + 6;
    const dockRect = dock && dock.isConnected ? dock.getBoundingClientRect() : null;
    const edge = vp.top + pane.clientHeight; // above the sideways scrollbar
    const dockTop = dockRect && dockRect.height > 0 ? Math.min(edge, dockRect.top) : edge;
    const bottom = dockTop - 6;
    if (onlyUnderDock && !(rect.bottom > bottom && rect.top < edge)) return;
    if (rect.bottom > bottom && !inHead) pane.scrollTop += Math.min(rect.bottom - bottom, rect.top - top);
    else if (rect.top < top) pane.scrollTop -= top - rect.top;
    if (onlyUnderDock) return;
    const left = vp.left + 6;
    const right = vp.left + pane.clientWidth - 6;
    if (rect.right > right) pane.scrollLeft += Math.min(rect.right - right, rect.left - left);
    else if (rect.left < left) pane.scrollLeft -= left - rect.left;
  }

  // Show a cell just opened with what is under its row. Full screen the
  // view scrolls to them. On the page they are fitted as a composer is: the
  // least scroll that has the row and its notes on the page the cell is on,
  // measured without the lead a card was given to clear a page top, which
  // the fit makes needless.
  function revealCellNotes(table, cell) {
    const notes = cellNotes(table, cell).filter((note) => note.classList.contains('md-in-gap'));
    if (!notes.length) return;
    if (fullViewState()) { revealCellGapInFullView(notes[0]); return; }
    const first = notes[0].getBoundingClientRect();
    const leads = notes.reduce((sum, note) => sum + cellGapLead(note), 0);
    const base = getProjectedOffsetTop(notes[0]) - cellGapLead(notes[0]);
    const top = base - (first.top - cellGapLead(notes[0]) - cell.getBoundingClientRect().top);
    const bottom = base + (Math.max(...notes.map((note) => note.getBoundingClientRect().bottom)) - leads - (first.top - cellGapLead(notes[0])));
    fitSpanOnPane(top, bottom + CELL_GAP.bottom, isInSecondaryPane(table) ? 'right' : 'left');
  }

  // Bring a note under a row on screen, with the cell it is about.
  function revealCellGapInFullView(note) {
    const at = noteCell(note);
    const table = at ? getAnchorElement({ id: at.anchorId }) : null;
    const cell = table && table.tagName === 'TABLE' ? cellAt(table, at) : null;
    const rects = [note, cell].filter(Boolean).map((el) => el.getBoundingClientRect()).filter((rect) => rect.height > 0);
    if (!rects.length) return;
    const top = Math.min(...rects.map((rect) => rect.top));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    revealInFullView({ top, bottom, left, right, height: bottom - top });
  }

  // The keys that turn a page scroll a full-screen view instead: a line for
  // an arrow, a screenful (less a table's header row, and a row kept in
  // view) for Space and the page keys.
  function scrollFullView(dx, dy, unit) {
    const pane = state.primaryPane;
    if (!pane) return;
    if (state.columnFocus) state.columnFocus.hold = null;
    const table = focusedTable();
    const head = table && table.tHead ? table.tHead.offsetHeight : 0;
    const page = unit === 'page';
    if (dy) pane.scrollTop += dy * (page ? Math.max(80, pane.clientHeight - head - 56) : 56);
    if (dx) pane.scrollLeft += dx * (page ? Math.max(96, pane.clientWidth - 96) : 96);
  }

  // Tab stays in the full-screen view: past its last control lies the
  // window underneath, which is not on screen.
  function keepTabInFullView(event) {
    if (state.editing && state.editing.el && state.editing.el.contains(event.target)) return false;
    const stops = Array.from(state.scroll.querySelectorAll('button, textarea, input, a[href]'))
      .filter((el) => !el.disabled && el.getClientRects().length > 0);
    const at = stops.indexOf(document.activeElement);
    const leaving = at < 0 || (event.shiftKey ? at === 0 : at === stops.length - 1);
    if (!leaving) return false;
    event.preventDefault();
    if (stops.length) stops[event.shiftKey ? stops.length - 1 : 0].focus({ preventScroll: true });
    return true;
  }

  // An image expands over the column where a view fills the window
  // (preload.js, viewsFillWindow): both are in the window's top layer, the
  // image's panel over the column's.
  function imageOpensOverColumn() {
    return !!state.columnFocus && !state.tableFocus && !!(window.pty && window.pty.viewsFillWindow);
  }

  // An image expanded from the pages is left for the column, as a table
  // is: the column on the image's block, in the middle of its screen, the
  // image still the reader's selection, as it is when the column is what
  // it was expanded from.
  function columnOnClose(block, image) {
    const restore = restoreSpreadOnClose();
    const id = getAnchorIdForTarget(block);
    const nth = Array.from(block.querySelectorAll('img')).indexOf(image);
    const token = state.openToken;
    return () => {
      restore();
      if (!band.isOpen() || token !== state.openToken) return;
      if (!enterColumnFocus(getAnchorElement({ id }))) return;
      const shown = getAnchorElement({ id });
      const again = shown ? shown.querySelectorAll('img')[nth] : null;
      if (again && !state.activeCard && !state.threadReply) armBlock(shown, { image: again, link: again.closest('a[href]') });
    };
  }

  function restoreSpreadOnClose() {
    const top = state.primaryPane.scrollTop;
    const gridTop = state.spreadGridTop;
    const token = state.openToken;
    return () => {
      if (!band.isOpen() || token !== state.openToken) return;
      state.spreadGridTop = gridTop;
      updateBottomSpacer();
      state.primaryPane.scrollTop = top;
      realignPagesPreservingTop();
      scheduleArticleImageSettle();
    };
  }

  function anchorBlockOf(node) {
    const el = node && node.nodeType === 3 ? node.parentElement : node;
    return el && el.closest ? el.closest('[data-md-anchor-id]') : null;
  }

  // The block a press or its click is for, a block's start in the margin
  // included. A double click in the margin asks for the column (blockBeside),
  // so only a single one is at a start.
  function pressedBlock(event) {
    const el = event.target;
    return event.detail > 1 ? anchorBlockOf(el) : blockFor(el, event.clientX, event.clientY);
  }

  function blockFor(el, x, y) {
    if (!el || !el.closest || el.closest(PAGE_CHROME)) return anchorBlockOf(el);
    return blockAtPoint(el, x, y, anchorBlockOf, state.editing && state.editing.el);
  }

  function handleArticleClick(event) {
    if (!band.isOpen()) return; // the shell stays mounted while closed; nothing here is live
    // The click that ends a virtual drag is the drag's release, not a click.
    if (state.vdragConsumedClick) {
      state.vdragConsumedClick = false;
      event.preventDefault();
      return;
    }
    // A link in the article never navigates on its own: index.html is the whole
    // app, and a browser-style navigation would take the terminal with it. What
    // the click means is decided below.
    const link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (link) event.preventDefault();

    if (state.editing) return; // caret moves natively inside the editable block
    // A click outside an open reply's card collapses the reply (its text rests
    // as a draft row in the card); the click then acts as usual.
    if (state.threadReply && !(state.threadReply.card && state.threadReply.card.contains(event.target))) {
      collapseThreadReply();
    }
    // The plain click belongs to the doc, not to the link. Every word here is
    // something to comment on or rewrite, link text included — and arming a block
    // costs nothing (a caret and a hint, cleared by the next click elsewhere)
    // while following a link swaps the doc out or leaves the app. So the cheap
    // reversible act keeps the bare click and the disruptive one takes a
    // modifier (ctrl/cmd/alt). The block hint names it whenever a link is under
    // the caret.
    if (link && isFollowModifier(event)) {
      followLink(link);
      return;
    }

    const target = pressedBlock(event);
    if (!target || !state.spreadLayout || !state.spreadLayout.contains(target)) return;
    if (state.activeCard && state.activeCard.card.contains(event.target)) return;

    const image = event.target.closest('img');
    if (!image && getCurrentSelectionContext()) {
      // The click that made the selection, the last of a double or triple
      // click or a Shift-click, arms it. A plain single click, on it or
      // anywhere, lets go of it and is a click like any other, as in a
      // browser and on a review: without that, a click on the selection
      // only armed it again, and nothing but a click on other text let go.
      if (event.detail > 1 || event.shiftKey) {
        event.preventDefault();
        activateSelectionFromDom();
        return;
      }
      letGoOfSelection();
    }

    event.preventDefault();
    // Read the click on the layout it was aimed at: folding an open composer
    // below moves the text under the pointer, and the hit-tests would then
    // miss (the caret would hold the block's end instead).
    const caret = clickCaretOffset(target, event.clientX, event.clientY);
    // What's under the pointer picks the state. A word is a subject: the block
    // arms for a comment. Your own strike or insertion is a suggestion you
    // revise, and a gap between two words holds nothing to comment on: both
    // open the editor there.
    const ownMark = !image && event.target.closest('del.md-pending-del, ins.md-pending-ins');
    const gap = !image && !ownMark && event.detail <= 1
      ? gapOffsetAt(target, event.clientX, event.clientY)
      : null;
    // Full screen, what the click settles may close a gap above it (a
    // composer resting, a reply folding): the clicked cell, or in the
    // column the clicked block, stays under the pointer.
    const hold = state.tableFocus ? holdCellInTableFocus(event.target)
      : state.columnFocus ? holdBlockInColumn(target) : null;
    settleActiveCardForClick();
    if (hold) hold();
    if ((ownMark || gap != null) && openEditorAt(target, gap != null ? gap : caret, { gap: gap != null })) return;
    // A cell that has something on it shows it, as a spreadsheet's marked
    // cell does: one queued comment alone opens for typing again, anything
    // else opens under the cell's row, and the cell is armed as any clicked
    // cell is.
    const cell = cellOf(event.target, target);
    if (cell && !image && !link) {
      const at = cellIndexOf(target, cell);
      const article = target.closest('.md-viewer-body');
      const anchorId = getAnchorIdForTarget(target);
      const waiting = soleWaitingCommentAt(target, cell);
      if (waiting && openWaitingComment(waiting, target)) return;
      if (at && openCellNotes(target, cell)) {
        // Opening one thread as its card draws the page again.
        const table = article ? getArticleAnchorById(article, anchorId) : null;
        const again = table && table.tagName === 'TABLE' ? cellAt(table, at) : null;
        if (again) armBlock(table, { cell: again });
        if (again) revealCellNotes(table, again);
        return;
      }
    }
    armBlock(target, { link, image, cell });
  }

  // A click elsewhere settles an open comment card: text queues, empty
  // discards (emptying a reopened draft IS the delete — the mark has no ✕).
  // Esc keeps restore semantics.
  function settleActiveCardForClick() {
    if (!state.activeCard) return;
    if (getActiveMarkdownCommentText()) {
      queueActiveMarkdownCommentDraft();
    } else {
      closeActiveCard({ restoreQueuedDraft: false });
      clearActiveTarget();
    }
  }

  // On-screen offset of the gap under (x, y), or null: the caret spot just
  // before the space between two words or before the punctuation after one,
  // before a block's first word or after its last, or in a table at the start
  // or end of the clicked cell, which for an empty cell is anywhere in it. A
  // sealed block takes no edits, so a click there stays a block click.
  function gapOffsetAt(target, x, y) {
    if (!target || (target.closest && target.closest('.md-sealed'))) return null;
    // A sealed cell of a table takes none either; the cells beside it do.
    const open = (node) => {
      const cell = cellOf(node, target);
      return !(cell && cell.classList.contains('md-sealed'));
    };
    const gap = gapCharAtPoint(target, x, y);
    if (gap) return open(gap.node) ? getTextOffsetWithin(target, gap.node, gap.index, ON_SCREEN) : null;
    const edge = blockStartAtPoint(target, x, y) || blockEndAtPoint(target, x, y);
    if (edge) return open(edge.node) ? getTextOffsetWithin(target, edge.node, edge.offset, ON_SCREEN) : null;
    const empty = emptyCellAtPoint(target, x, y);
    return empty && !empty.classList.contains('md-sealed') ? getTextOffsetWithin(target, empty, 0, ON_SCREEN) : null;
  }

  // A click that edits goes straight to the editor: at a gap the block caret
  // sits on the space; on the user's own mark the caret lands where clicked. False when the
  // block refuses the editor, so the caller arms it for a comment instead.
  function openEditorAt(target, caret, { gap = false, focusNote = false } = {}) {
    if (state.editing || !target) return false;
    if (blockEditBlockedReason(target, cellAt(target, entryCellOf(target, null, caret, null, null)))) return false;
    state.activeSelection = null; // the click supersedes any armed selection
    openBlockEditor(target, null, { caret });
    const session = state.editing;
    if (!session) return false;
    if (gap && caret != null) {
      session.gapOpened = true;
      showGapCaret(session, caret);
    } else if (!focusNote) {
      restCaretBetweenWords(session, settleCaretAfterWord(session.el)); // a click on your own word
    }
    if (focusNote && session.composer) {
      try { session.composer.focus(); } catch {}
    }
    return true;
  }

  // The gap caret: the native caret just before the space, drawn as a block
  // (caret-shape), so it covers exactly the space it will type into; at a
  // block's end, after its last word.
  function showGapCaret(session, offset) {
    clearGapCaret(session);
    const el = session && session.el;
    if (!el || !isBetweenWords(el, offset)) return;
    setCaretWithin(el, offset, ON_SCREEN);
    // The caret is at an end when nothing follows it: in the block, or in a
    // table in its cell, where the end caret is then drawn.
    const sel = window.getSelection && window.getSelection();
    const cell = sel && sel.rangeCount ? cellOf(sel.focusNode, el) : null;
    let rest = getSearchableTextNodes(el, ON_SCREEN).text.slice(offset);
    if (cell) {
      const tail = document.createRange();
      tail.selectNodeContents(cell);
      tail.setStart(sel.focusNode, sel.focusOffset);
      rest = tail.toString();
    }
    markGapCaret(el, !/\S/.test(rest), cell);
    session.gapCaret = { offset };
  }

  // Ends the gap caret; true when there was one (the key that ended it acts
  // at the gap). Clears both copies: a handover can leave the class behind.
  function clearGapCaret(session = state.editing) {
    const open = !!(session && session.gapCaret);
    if (session) session.gapCaret = null;
    for (const el of document.querySelectorAll('.md-viewer-body .md-gap-caret')) unmarkGapCaret(el);
    return open;
  }

  // The gap caret lives exactly as long as the caret stays at its gap: a click
  // or an arrow elsewhere ends it.
  function syncGapCaretToSelection() {
    const session = state.editing;
    if (!session || !session.gapCaret) return;
    const sel = window.getSelection && window.getSelection();
    const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const here = r && r.collapsed && session.el.contains(r.startContainer)
      ? getTextOffsetWithin(session.el, r.startContainer, r.startOffset, ON_SCREEN)
      : null;
    if (here !== session.gapCaret.offset) clearGapCaret(session);
  }

  // The pointer is amber where a click edits and plain where it comments, so
  // a click's meaning shows before it: amber over a gap, and while an edit is
  // open over the whole of what it edits, where a click on a word moves the
  // caret after it (elsewhere that click ends the edit and arms its block).
  let gapHoverRaf = 0;
  function handleGapHover(event) {
    state.gapHoverPoint = { x: event.clientX, y: event.clientY, el: event.target };
    refreshGapHover();
  }

  // Read again when an edit opens or ends under a pointer that stays put.
  function refreshGapHover() {
    if (gapHoverRaf || !state.gapHoverPoint) return;
    gapHoverRaf = requestAnimationFrame(() => {
      gapHoverRaf = 0;
      const layout = state.spreadLayout;
      const p = state.gapHoverPoint;
      if (!layout || !p) return;
      // What is under the pointer now: an edit's end lays the page out again.
      let el = null;
      if (typeof document.elementFromPoint === 'function') {
        try { el = document.elementFromPoint(p.x, p.y); } catch {}
      }
      el = el || p.el;
      let on = false;
      if (el && el.closest && !state.vdrag && band.isOpen()) {
        const target = blockFor(el, p.x, p.y);
        on = !!target && layout.contains(target)
          && (editsOnAt(target, el) || (!el.closest('img') && gapOffsetAt(target, p.x, p.y) != null));
      }
      layout.classList.toggle('md-gap-hover', on);
    });
  }

  // What lies over or among the page's text without being it: cards, an
  // edit's strip, their controls. A press there is theirs.
  const PAGE_CHROME = '.md-comment-card, .md-queued-comment-card, .md-pending-strip, .md-thread-card, .md-thread-waiting-line, button, textarea, input';

  // Whether a click on `node` in block `target` goes on with the open edit:
  // in its block, either copy (carryPressPastEdit hands the edit over to the
  // other), and in a table in its cell; not on a card or the edit's strip.
  function editsOnAt(target, node) {
    const session = state.editing;
    if (!session || getAnchorIdForTarget(target) !== session.anchorId) return false;
    if (node.closest(PAGE_CHROME)) return false;
    return !session.cell || sameCell(cellIndexOf(target, cellOf(node, target)), session.cell);
  }

  // Where a click puts the caret in a block, in on-screen text: a click just
  // past a strike holds the caret past it, where ⌫ takes the strike back.
  // Null when the hit-test misses the block.
  function clickCaretOffset(target, x, y) {
    try {
      const range = document.caretRangeFromPoint(x, y);
      if (range && target.contains(range.startContainer)) {
        return getTextOffsetWithin(target, range.startContainer, range.startOffset, ON_SCREEN);
      }
    } catch {}
    return null;
  }

  function imageIndexInBlock(target, image) {
    return image ? Array.from(target.querySelectorAll('img')).indexOf(image) : -1;
  }

  // A click on a block's words arms it for a comment: it takes the comment
  // yellow, and anything typed opens the comment (an image click outlines the
  // image). No caret: an edit starts at a gap, a mark, or a selection.
  function armBlock(target, { link = null, image = null, cell = null } = {}) {
    setActiveTarget(target, { link, image, selection: image ? null : cellSelectionRecord(target, cell) });
  }

  // The wash marks what a letter comments on: the block, or in a table the
  // one cell that was clicked. A selection target wears its own yellow. The
  // cell is found by the record's span of text, which a refresh keeps on the
  // quoted words when the table around them changes shape.
  function washTarget(target, selection) {
    if (!target) return;
    if (!selection) { target.classList.add('md-comment-target-active'); return; }
    if (!selection.cell) return;
    const range = createTextRangeWithin(target, selection.selectionStart, selection.selectionEnd);
    const cell = range ? cellOf(range.startContainer, target) : null;
    if (cell) cell.classList.add('md-comment-target-active');
  }

  function unwashTarget(target) {
    if (!target) return;
    target.classList.remove('md-comment-target-active');
    if (target.tagName !== 'TABLE') return;
    for (const cell of target.querySelectorAll('.md-comment-target-active')) cell.classList.remove('md-comment-target-active');
  }

  // A table is one block, but a click points at one of its cells: the cell is
  // what a comment quotes. It is named by its place, row and column, which
  // both copies of the table and a fresh layout of it share.
  function cellIndexOf(table, cell) {
    if (!table || !cell || !cell.parentElement) return null;
    const row = Array.from(table.querySelectorAll('tr')).indexOf(cell.parentElement);
    const col = Array.from(cell.parentElement.children).indexOf(cell);
    return row < 0 || col < 0 ? null : { row, col };
  }

  function cellAt(table, index) {
    if (!table || !index || table.tagName !== 'TABLE') return null;
    const row = table.querySelectorAll('tr')[index.row];
    return (row && row.children[index.col]) || null;
  }

  // The clicked cell as a comment's target: its text as a span of the table's
  // text, the record a selection of exactly those words would make, marked as
  // a cell. Everything a selection's comment does then holds for it (the
  // quote, its place across a refresh, To edit), while the keys and the wash
  // stay a block's. Null when the cell has nothing to quote: the table is the
  // target then.
  function cellSelectionRecord(target, cell) {
    const index = cell && target && target.tagName === 'TABLE' ? cellIndexOf(target, cell) : null;
    if (!index) return null;
    const text = getSearchableTextNodes(cell).text;
    const lead = text.search(/\S/);
    if (lead < 0) return null;
    const base = getTextOffsetWithin(target, cell, 0);
    const anchorId = getAnchorIdForTarget(target);
    return {
      target,
      anchorId,
      endAnchorId: anchorId,
      selectedText: text.trim(),
      selectionStart: base + lead,
      selectionEnd: base + text.replace(/\s+$/, '').length,
      targetKind: 'selection',
      sourceStartLine: getTargetSourceStartLine(target),
      pane: isInSecondaryPane(target) ? 'right' : 'left',
      rect: null,
      cell: index,
    };
  }

  // What tells the agent which cell a quote from a table is in: the text of
  // its row, and the header of its column when the quote is inside one cell.
  // Null for a span outside a table or across rows.
  function tableContextFor(target, start, end) {
    if (!target || target.tagName !== 'TABLE') return null;
    const range = createTextRangeWithin(target, start, end);
    const from = range ? cellOf(range.startContainer, target) : null;
    const to = range ? cellOf(range.endContainer, target) : null;
    if (!from || !to || from.parentElement !== to.parentElement) return null;
    const head = target.tHead && target.tHead.rows[0];
    const column = from === to && head && head !== from.parentElement
      ? head.children[Array.from(from.parentElement.children).indexOf(from)]
      : null;
    return { row: tableRowText(from.parentElement), column: column ? tableCellText(column) : '' };
  }

  function tableCellText(cell) {
    return normalizeChangeMatchText(getSearchableTextNodes(cell).text);
  }

  // A row as an anchor's context: its cells' text, a space between.
  function tableRowText(row) {
    return Array.from(row.children).map(tableCellText).filter(Boolean).join(' ');
  }

  // The row, or the one cell, a thread's quote from a table sits in: the row
  // whose text is the anchor's context and, in it, the column under the
  // anchor's header. When no row reads as the context any more (the agent
  // changed another cell of it), the first row holding the quote in that
  // column stands in. Null when the anchor names neither or nothing matches.
  function tableAnchorScope(target, anchor) {
    if (!target || target.tagName !== 'TABLE' || !anchor) return null;
    const rows = Array.from(target.querySelectorAll('tr'));
    const head = target.tHead && target.tHead.rows[0];
    const column = normalizeChangeMatchText(anchor.column);
    const col = column && head
      ? Array.from(head.children).findIndex((th) => cellSourceText(th) === column || tableCellText(th) === column)
      : -1;
    const context = normalizeChangeMatchText(anchor.context);
    const snippet = snippetMatchText(anchor.snippet);
    // As the document has the row first: an edit's marks waiting in another
    // of its cells change how it reads on screen, not which row it is.
    const sourceRow = (tr) => Array.from(tr.children).map(cellSourceText).filter(Boolean).join(' ');
    const row = (context && (rows.find((tr) => sourceRow(tr) === context) || rows.find((tr) => tableRowText(tr) === context)))
      || (col >= 0 && snippet && rows.find((tr) => tr !== head && tr.children[col] && tableCellText(tr.children[col]).includes(snippet)));
    if (!row) return null;
    return (col >= 0 && row.children[col]) || row;
  }

  // The cell an open thread on a table is about: the one its anchor names
  // or, for a quote the anchor gives no column for (a header cell's, one
  // that runs across cells), the cell the quote begins in, where its queued
  // comment was marked before it was sent. Null for a thread on the whole
  // table.
  function threadCellIn(target, thread) {
    if (!target || target.tagName !== 'TABLE') return null;
    const scope = tableAnchorScope(target, thread.anchor);
    if (scope && /^T[DH]$/.test(scope.tagName)) return scope;
    const range = createThreadAnchorRanges(target, thread)[0];
    const node = range ? range.startContainer : null;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const cell = el && el.closest ? el.closest('td, th') : null;
    return cell && target.contains(cell) ? cell : null;
  }

  // A sent edit of one cell, drawn back in that cell. scope is where its
  // anchor points (tableAnchorScope): the cell, or its row when the anchor
  // names no column, as a header cell's does. Returns the cell, or null when
  // no cell there reads as it did when the edit was sent.
  function decorateSentCell(scope, segments) {
    const old = normalizeChangeMatchText(segments.map((g) => (g.kind === 'ins' ? '' : g.text)).join(''));
    const cells = /^T[DH]$/.test(scope.tagName) ? [scope] : Array.from(scope.children);
    const untouched = (cell) => !cell.querySelector('ins.md-sent-ins, del.md-sent-del');
    if (!old) {
      // Words for an empty cell: there is no text to find them a place in.
      const cell = cells.length === 1 && untouched(cells[0]) && !cellSourceText(cells[0]) ? cells[0] : null;
      if (!cell) return null;
      for (const seg of segments) {
        if (seg.kind !== 'ins' || !seg.text) continue;
        const ins = document.createElement('ins');
        ins.className = 'md-sent-ins';
        ins.textContent = seg.text;
        cell.appendChild(ins);
      }
      return cell.querySelector('ins.md-sent-ins') ? cell : null;
    }
    const cell = cells.find((c) => untouched(c) && cellSourceText(c) === old);
    return cell && decorateMergedIntoBlock(cell, segments, 'sent') ? cell : null;
  }

  function handlePaneWheelIntent(event) {
    if (!state.activeCard) return;
    if (state.activeCard.card && state.activeCard.card.contains(event.target)) return;
    if (getActiveMarkdownCommentText()) {
      queueActiveMarkdownCommentDraft();
      return;
    }
    closeActiveCard({ restoreQueuedDraft: false });
    clearActiveTarget();
  }

  function setActiveTarget(target, { selection = null, link = null, image = null } = {}) {
    if (!target) return;
    clearActiveTarget();
    clearLandingTarget();
    washTarget(target, selection);
    state.activeTarget = target;
    state.activeSelection = selection;
    state.activeImage = image;
    if (image) {
      image.classList.add('md-copy-image');
      state.copyBtn.reset();
    }
    state.activeLink = link;
    state.activeTargetPane = selection && selection.pane
      ? selection.pane
      : (isInSecondaryPane(target) ? 'right' : 'left');
    showHint(target, { selection, link });
    syncBarActions();
    updateSelectionHighlights();
    focusViewer();
  }

  // Clicking link text arms the block like any other text, so the hint is where
  // the link says it is still a link — named only when you actually landed on
  // one, so it never nags on ordinary prose.
  const FOLLOW_HINT = platform === 'darwin' ? ' · ⌘click follows' : ' · ctrl+click follows';

  // The key guide lives in the band's bar (see ensureMounted), one fixed slot
  // for block and selection targets alike — page geometry and page flips
  // cannot take it off screen the way flow or floating chrome could be.
  function showHint(target, { selection = null, link = null } = {}) {
    hideHint();
    if (!state.barHint) return;
    const edits = selection && !selection.cell && !takesCommentsOnly(target, selection);
    state.barHint.textContent = (edits ? 'letters and digits comment · other keys edit' : 'type to comment')
      + (state.activeImage && (!fullViewState() || imageOpensOverColumn()) ? ' · double-click to expand' : '') + (link ? FOLLOW_HINT : '');
    state.barHint.classList.add('on');
    state.hint = state.barHint;
  }

  function getSectionHierarchyForTarget(target) {
    const line = Number(target && target.getAttribute('data-source-start-line'));
    return getSectionHierarchyForLine(state.doc ? state.doc.headings : [], line);
  }

  function openCommentCard(initialComment = '', {
    seedFrom,
    queueMode = false,
    queueIndex = null,
    originalQueuedComment = null,
    startedAt = null, // an edit turned comment was begun as the edit
  } = {}) {
    const target = state.activeTarget;
    if (!target || state.activeCard) return false;
    hideHint();

    const card = document.createElement('div');
    card.className = 'md-comment-card';

    // Two exits with different blast radius. Escape backs out of this SESSION:
    // a revisit's original comment survives as its one-line mark. Discard
    // destroys the COMMENT — the typed draft, and on a revisit the queued
    // original too; it is also the only visible way to delete a queued
    // comment. Same grammar as the edit strip: the button destroys, Escape
    // retreats.
    const cancel = () => {
      closeActiveCard({ restoreQueuedDraft: queueMode });
      clearActiveTarget();
    };
    const discard = () => {
      closeActiveCard();
      clearActiveTarget();
      syncDrafts();
    };
    // The muscle-memory miss: select, type, and the letter opened a comment
    // when the hand meant to type over the selection. To edit converts: the
    // card's text enters the block editor as the replacement, as if the first
    // key had been an editing key. The edit's strip carries the reverse. The target and its selection record stay
    // armed across the card's close; openBlockEditor consumes them as the
    // entry point. A block the editor refuses keeps the card (and its text).
    const toEdit = () => {
      const blocked = blockEditBlockedReason(target,
        cellAt(target, entryCellOf(target, null, null, state.activeSelection, composer.textarea.value)));
      if (blocked) {
        if (typeof showToast === 'function') showToast(blocked);
        return;
      }
      if (!getBlockSourceRange(target)) return;
      const text = composer.textarea.value;
      const startedAt = state.activeCard ? state.activeCard.startedAt : null;
      closeActiveCard();
      openBlockEditor(target, null, { entryText: text, startedAt });
    };
    // Enter always sends; queueing happens by moving to another paragraph. The
    // primary flushes everything — this comment plus anything already queued.
    const pendingCount = sendsWithIt();
    const primaryLabel = pendingCount > 0 ? `Send all (${pendingCount + 1})` : 'Send';
    // Shared composer (comment-ui) — same widget as the review viewer. Placement,
    // queue/draft, autogrow and spread-fit stay md's; only the textarea + buttons
    // come from the shared piece. onInput drives autogrow/fit/footer.
    const composer = createComposer({
      placeholder: 'Comment...',
      seed: initialComment,
      seedFrom,
      rows: 2,
      onCancel: cancel,
      onInput: () => {
        autoGrowTextarea(composer.textarea);
        syncActiveCommentPlaceholder();
        fitActiveCommentCard();
      },
      actions: [
        { label: 'Discard', onClick: discard },
        { label: primaryLabel, primary: true, title: 'Enter', onClick: () => submitComment() },
        toPromptAction(() => submitComment({ toPrompt: true })),
        // Fresh cards on a selection only: selecting and typing is the reflex
        // that means "replace this". A block comment has no spot to edit at,
        // and a revisited queued comment is a comment. A table's clicked cell
        // has one: a cell holds a value, and typing a new one over it is the
        // habit a table teaches, so the text replaces the cell's.
        ...(queueMode || !state.activeSelection || takesCommentsOnly(target, state.activeSelection) ? [] : [{
          label: 'To edit',
          key: 'e',
          shortcut: modKeyLabel('e'),
          title: state.activeSelection.cell
            ? 'Put what you typed into the page as an edit, in place of the cell\'s text'
            : 'Put what you typed into the page as an edit, in place of the selection',
          onClick: () => toEdit(),
        }]),
      ],
    });
    composer.textarea.spellcheck = true;
    // For a comment on the whole table, which floats over it; a cell's lies
    // in the gap under its row, covers nothing, and shows no grip.
    if (state.tableFocus) card.appendChild(buildCardGrip(card));
    card.appendChild(composer.root);

    // The composer seats where the reader finished: after the selection's END
    // anchor, in the article of the pane the drag released on — the start may
    // be a page behind, and typing must not jump backward away from the
    // mouseup point. (A live card can sit in either article; a right-page
    // block click has always seated it in the secondary copy.)
    let seatEl = target;
    const seatSelection = state.activeSelection;
    if (seatSelection && (seatSelection.endAnchorId || seatSelection.anchorId)) {
      const article = seatSelection.pane === 'right' ? state.secondaryArticle : state.article;
      const seatId = seatSelection.endAnchorId || seatSelection.anchorId;
      const end = article ? article.querySelector(`[data-md-anchor-id="${seatId}"]`) : null;
      if (end) seatEl = end;
    }
    const placeholder = createCommentPlaceholderForTarget(seatEl);
    insertCommentFlowElementAfterTarget(seatEl, card);
    const activeSelection = originalQueuedComment && isMarkdownSelectionKind(originalQueuedComment.targetKind)
      ? originalQueuedComment
      : state.activeSelection;
    const targetKind = activeSelection && (activeSelection.selectedText || isMarkdownSelectionKind(activeSelection.targetKind))
      ? (isMarkdownSelectionKind(activeSelection.targetKind) ? activeSelection.targetKind : 'selection')
      : 'block';
    state.activeCard = {
      card,
      target,
      placeholder,
      textarea: composer.textarea,
      sendButton: composer.primaryButton,
      pane: state.activeTargetPane || (isInSecondaryPane(target) ? 'right' : 'left'),
      targetKind,
      anchorId: isMarkdownSelectionKind(targetKind) && activeSelection && activeSelection.anchorId
        ? activeSelection.anchorId
        : getAnchorIdForTarget(target),
      endAnchorId: isMarkdownSelectionKind(targetKind) && activeSelection && activeSelection.endAnchorId
        ? activeSelection.endAnchorId
        : (isMarkdownSelectionKind(targetKind) && activeSelection && activeSelection.anchorId
          ? activeSelection.anchorId
          : getAnchorIdForTarget(target)),
      selectedText: isMarkdownSelectionKind(targetKind) ? String(activeSelection.selectedText || '') : '',
      cell: isMarkdownSelectionKind(targetKind) && activeSelection.cell ? activeSelection.cell : null,
      selectionStart: isMarkdownSelectionKind(targetKind) && Number.isFinite(activeSelection.selectionStart)
        ? activeSelection.selectionStart
        : 0,
      selectionEnd: isMarkdownSelectionKind(targetKind) && Number.isFinite(activeSelection.selectionEnd)
        ? activeSelection.selectionEnd
        : (
          isMarkdownSelectionKind(targetKind)
            ? (Number.isFinite(activeSelection.selectionStart) ? activeSelection.selectionStart : 0) + String(activeSelection.selectedText || '').length
            : 0
        ),
      queueMode,
      queueIndex,
      originalQueuedComment,
      startedAt: Number.isFinite(startedAt) ? startedAt
        : (originalQueuedComment && Number.isFinite(originalQueuedComment.startedAt) ? originalQueuedComment.startedAt : Date.now()),
    };
    updateSelectionHighlights();

    autoGrowTextarea(composer.textarea);
    syncActiveCommentPlaceholder();
    fitActiveCommentCard({ opening: true });
    composer.focus();
    return true;
  }

  function openQueuedMarkdownCommentForEdit(comment, mark) {
    if (!comment || !comment.target) return false;

    // Resizing or paging can reveal the mark in the other article copy. Seat
    // the composer in the clicked copy, not the saved authoring pane (which
    // may now clip it entirely and leave only its blank spacer in view).
    // Capture the pane before removing the marks detaches the clicked one.
    const pane = isInSecondaryPane(mark) ? 'right' : 'left';
    const article = pane === 'right' ? state.secondaryArticle : state.article;
    const target = getArticleAnchorById(article, comment.anchorId);
    if (!target) return false;

    if (getActiveMarkdownCommentText()) {
      queueActiveMarkdownCommentDraft();
    } else if (state.activeCard) {
      closeActiveCard({ restoreQueuedDraft: !!state.activeCard.queueMode });
      clearActiveTarget();
    }

    const queueIndex = state.queuedComments.indexOf(comment);
    if (queueIndex === -1) return false;

    state.queuedComments.splice(queueIndex, 1);
    removeQueuedMarkdownCommentCard(comment);
    // Keep the selection's seating pane and later requeue/Escape restoration
    // consistent with the new target; its text and anchor offsets stay intact.
    comment.target = target;
    comment.pane = pane;

    clearActiveTarget();
    clearLandingTarget();
    const onSelection = isMarkdownSelectionKind(comment.targetKind);
    washTarget(comment.target, onSelection ? comment : null);
    state.activeTarget = comment.target;
    state.activeTargetPane = pane;
    state.activeSelection = onSelection ? comment : null;
    syncBarActions();
    return openCommentCard(comment.comment, {
      queueMode: true,
      queueIndex,
      originalQueuedComment: comment,
    });
  }

  // One send: the composer's Enter, the pill, and ⌘↩ are the same action —
  // everything pending (edit hunks with notes + comment drafts, the active
  // composer's text included) hands off as one turn.
  async function submitComment({ toPrompt = false } = {}) {
    if (!state.activeCard) return;
    const { textarea, sendButton } = state.activeCard;
    if (sendButton.disabled) return;
    if (!textarea.value.trim() && pendingBatchCount() === 0) return;
    sendButton.disabled = true; // also guards against a double Enter
    const sent = await sendEditBatch({ toPrompt, host: textarea.closest('.cu-composer') });
    if (!sent && state.activeCard) sendButton.disabled = false; // failed or declined; still open
  }

  function handleDocumentKeydown(event) {
    if (!state.shell || !band.isOpen()) return;
    // An open modal (viewer selector, path chooser, session picker) sits above
    // the viewer and owns the keyboard.
    if (document.querySelector('.at-modal-overlay')) return;
    if (isFindShortcut(event, platform)) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      // Full screen the bar opens inside the view (getSearchHost). Asked for
      // from the terminal beside the column, the search is the terminal's;
      // so is one asked for again from the bar of a search that is.
      const current = typeof getSearchState === 'function' ? getSearchState() : null;
      const inBar = !!(event.target && event.target.closest && event.target.closest('#search-bar'));
      const terminals = !!terminalDock && terminalDock.isDocked() && (terminalDock.owns(event.target)
        || (inBar && !!current && current.isOpen && current.scope === 'terminal'));
      if (typeof openSearchBar === 'function') openSearchBar(terminals ? 'terminal' : 'markdown');
      return;
    }
    // A key typed in the terminal beside the column is the terminal's: its
    // letters are no comment, and its Esc and Tab are the CLI's. So is one
    // typed in the composer of a comment on the terminal, which is drawn
    // over the view (renderer.js).
    if (terminalDock && terminalDock.owns(event.target)) return;
    if (event.target && event.target.closest && event.target.closest('.terminal-comment-bubble')) return;
    if (fullViewState() && event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey
      && keepTabInFullView(event)) return;
    const searchBarTarget = event.target && event.target.closest
      ? event.target.closest('#search-bar')
      : null;
    const currentSearchState = typeof getSearchState === 'function' ? getSearchState() : null;
    // Esc closes an open search before anything under it, wherever the
    // keyboard is: on the page, in the bar's field, or on one of its buttons.
    if (
      event.key === 'Escape'
      && currentSearchState
      && currentSearchState.isOpen
      && currentSearchState.scope === 'markdown'
      && typeof closeSearchBar === 'function'
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      closeSearchBar();
      return;
    }
    // Any other key typed in the search bar is the bar's: no letter of a
    // query is a comment's, and its Enter steps and sends nothing.
    if (searchBarTarget) return;
    // A composer whose DOM was ripped by a re-render must not keep the
    // keyboard hostage — heal the state instead of swallowing every key.
    if (state.threadReply && state.threadReply.root && !state.threadReply.root.isConnected) {
      collapseThreadReply();
    }
    if (state.activeCard && state.activeCard.card && !state.activeCard.card.isConnected) {
      closeActiveCard();
      clearActiveTarget();
    }
    if (event.key === 'Escape' && state.vdrag) {
      event.preventDefault();
      cancelVdrag();
      return;
    }
    // ⌘/Ctrl+C with an armed target and no live native selection: the native
    // clipboard cannot see a document-space selection record (a cross-page
    // record has no live DOM range) and has nothing at all for a clicked
    // block — so copy what's armed, exactly as the bar's ⧉ button would (a
    // heading's section, a block, a selection's text, or an image). A live native
    // selection (double-click) and any focused field keep the native copy.
    if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 'c'
      && state.activeTarget
      && state.shell && state.shell.contains(event.target)
      && isTypingTarget(event.target)) {
      const native = window.getSelection && window.getSelection();
      if (!native || native.isCollapsed) {
        event.preventDefault();
        state.copyBtn.copy();
        return;
      }
    }
    if (event.key === 'Escape' && state.threadReply) {
      event.preventDefault();
      closeThreadReply();
      return;
    }
    // Keys typed in the reply composer are its own — flips and comment dispatch
    // must not fire under a typing reply. Keys landing elsewhere (a click-away
    // collapses the reply; focus can also leave it) are the page's as usual.
    if (state.threadReply && state.threadReply.root.contains(event.target)) return;
    // The card's own composer consumes Esc when focused; this rung catches a
    // card the keyboard can no longer reach, so Esc always has an exit.
    if (event.key === 'Escape' && state.activeCard) {
      event.preventDefault();
      closeActiveCard({ restoreQueuedDraft: !!state.activeCard.queueMode });
      clearActiveTarget();
      return;
    }
    if (state.activeCard) return;
    if (event.key === 'Escape' && state.activeTarget) {
      event.preventDefault();
      if (state.activeSelection) letGoOfSelection();
      else clearActiveTarget();
      return;
    }
    // Esc cancels the innermost active thing: an open editor reverts before
    // the band may hide.
    if (event.key === 'Escape' && state.editing) {
      event.preventDefault();
      revertBlockEditor();
      return;
    }
    // Esc backs out of the cells opened by hand before it closes the table.
    if (event.key === 'Escape' && state.tableFocus && closeCellNotes(openCellKeysInTableFocus())) {
      event.preventDefault();
      return;
    }
    // With nothing left to back out of, Esc leaves a full-screen view: a
    // table for the view it was opened from, the column for the terminal,
    // as Esc on the pages does.
    if (event.key === 'Escape' && fullViewState()) {
      event.preventDefault();
      backFromFullView();
      return;
    }
    // Nothing else consumed Esc → roll the band up (escToHide:false on the band,
    // so md owns this, after letting a card/target cancel first).
    if (event.key === 'Escape') {
      event.preventDefault();
      band.hide();
      return;
    }
    // The page-wide finishing chords, live only while a batch is pending and
    // only outside a composer (a composer's textarea handles its own keys and
    // the event still bubbles here). Cmd/Ctrl+Enter puts the batch in the
    // prompt for the user to finish typing — the composers' To prompt, page-
    // wide; with Shift it sends, the old end-of-turn. Both commit any open
    // editor first. Empty batch = no-op.
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter'
      && !(event.target && event.target.closest && event.target.closest('.cu-composer'))) {
      if (state.editing || pendingBatchCount() > 0) {
        event.preventDefault();
        if (state.editing) commitBlockEditor();
        sendEditBatch({ toPrompt: !event.shiftKey });
        return;
      }
    }
    // An open block editor owns the keyboard on its own surface: Enter sends
    // (like a comment and like ⌘↩ — the common finishing keystroke), and
    // Shift+Enter breaks the line in any block (the chat-input split; a
    // first-key Enter on a targeted block also breaks, via the entry path).
    // Rich-text shortcuts are swallowed (they would inject markup into the
    // document). Keys typed in the edit's note composer fall through to it —
    // it owns Enter (send) and Shift+Enter (newline) itself.
    if (state.editing) {
      const surface = state.editing.el;
      if (!surface || !surface.isConnected) {
        // The editing surface was detached by a re-render (no blur fires
        // for removed elements) — commit what was typed and release the lock.
        commitBlockEditor();
      } else {
        const inSurface = event.target === surface
          || !!(surface.contains && surface.contains(event.target));
        if (inSurface && event.key === 'Enter') {
          event.preventDefault();
          // At a fresh gap caret Enter breaks the line there, as a first key
          // on an armed block does; once anything is done it sends.
          const session = state.editing;
          const fresh = !(session.undoStack && session.undoStack.length);
          const atGap = clearGapCaret() && fresh;
          if (!event.shiftKey && !atGap) {
            commitBlockEditor();
            sendEditBatch();
          } else {
            insertLineBreakInBlock();
          }
        } else if (inSurface && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
          && !event.metaKey && !event.ctrlKey && !yoursBeside(surface, event.key === 'ArrowLeft')) {
          // Across the page's text the caret moves a word at a time (Shift:
          // the selection grows by words); through your own text the
          // browser moves it a letter.
          event.preventDefault();
          const backward = event.key === 'ArrowLeft';
          if (event.shiftKey) extendByWord(surface, backward);
          else {
            clearGapCaret();
            restCaretBetweenWords(state.editing, moveByWord(surface, backward));
          }
        } else if (inSurface && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
          && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          // The line move is the browser's; a caret that lands inside a page
          // word then rests after it.
          const session = state.editing;
          setTimeout(() => {
            if (state.editing !== session || !surface.isConnected) return;
            clearGapCaret(session);
            restCaretBetweenWords(session, settleCaretAfterWord(surface));
          }, 0);
        } else if (inSurface && isModKey(event, 'e')) {
          event.preventDefault();
          convertEditToComment();
        } else if (inSurface && (event.metaKey || event.ctrlKey) && !event.altKey
          && /^[zy]$/i.test(String(event.key))) {
          // ⌘/Ctrl+Z steps the session history back one action; Shift (or
          // Ctrl+Y) steps forward. The note composer has its own history
          // (comment-undo.js) — this rung only fires with the caret on the
          // surface. Held, a step every HOLD_WORD_MS.
          event.preventDefault();
          if (event.repeat && Date.now() - (state.lastUndoAt || 0) < HOLD_WORD_MS) return;
          state.lastUndoAt = Date.now();
          undoEditingStep(event.shiftKey || String(event.key).toLowerCase() === 'y');
        } else if (inSurface && (event.metaKey || event.ctrlKey) && /^[biu]$/i.test(event.key)) {
          event.preventDefault();
        }
        return;
      }
    }
    // Page-flip keys — focus must be inside the md band, so the terminal
    // keeps its own PageUp/arrows, and a composer field in the band keeps its
    // own Space/arrows too — otherwise Space page-flips instead of typing (it
    // silently ate spaces in the note/reply composers). A click hands
    // Space/arrows to the dispatch below, but PageUp/PageDown never belong to
    // a target: they keep flipping while one is armed — the caret is logical,
    // it survives the page move, and the bar guide stays up to say so.
    const flipTarget = event.target;
    const inBandField = !!flipTarget && (flipTarget.isContentEditable
      || /^(INPUT|TEXTAREA|SELECT)$/.test(flipTarget.tagName || ''));
    const pageOnlyKey = event.key === 'PageDown' || event.key === 'PageUp';
    // A block armed for a comment holds no caret, so Space and the arrows turn
    // pages there as they do with nothing armed; over a selection they edit.
    // A table's armed cell is a block in this: a click there costs nothing.
    // So is a selection on what takes comments only (a sent edit awaiting the
    // agent): it holds nothing to edit.
    const blockArmed = !!state.activeTarget && (!state.activeSelection || !!state.activeSelection.cell
      || takesCommentsOnly(state.activeTarget, state.activeSelection));
    if ((!state.activeTarget || pageOnlyKey || blockArmed) && state.shell.contains(flipTarget) && !inBandField) {
      const forward = event.key === 'PageDown' || event.key === 'ArrowDown'
        || (event.key === ' ' && !event.shiftKey);
      const backward = event.key === 'PageUp' || event.key === 'ArrowUp'
        || (event.key === ' ' && event.shiftKey);
      if (forward || backward) {
        event.preventDefault();
        if (fullViewState()) scrollFullView(0, forward ? 1 : -1, pageOnlyKey || event.key === ' ' ? 'page' : 'line');
        else flipSpread(forward ? 1 : -1);
        return;
      }
      // A table full screen also scrolls sideways.
      if (state.tableFocus && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        scrollFullView(event.key === 'ArrowRight' ? 1 : -1, 0, 'line');
        return;
      }
    }
    // Comment/edit dispatch only fires on a clicked target with its hint up,
    // and only from a typing surface — without these guards every printable
    // key in the app gets eaten while the band is open (shipped once via a
    // debug-log strip; pinned by a test now).
    if (!state.activeTarget || !state.hint) return;
    if (!isTypingTarget(event.target)) return;
    const paste = isPasteCommentShortcut(event);
    // On an armed block every typed character opens the comment: there is no
    // caret for it to edit at. Over a selection, letters and digits comment
    // and the other keys edit it (⌫ strikes it, punctuation types over it).
    const commentKey = blockArmed ? isPlainCommentKey(event) && event.key !== ' ' : isCommentEntryKey(event);
    if (paste || commentKey) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      if (paste) {
        // Seed the card with the clipboard; activeTarget is viewer state, so it
        // survives the async read.
        navigator.clipboard.readText().catch(() => '').then((text) => {
          openCommentCard(text || '', { seedFrom: 'paste' });
        });
        return;
      }
      openCommentCard(event.key, { seedFrom: 'key' });
      return;
    }
    // ⌫ or Delete on a sent edit says why nothing is struck.
    if (blockArmed && (event.key === 'Backspace' || event.key === 'Delete')
      && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const why = commentsOnlyReason(state.activeTarget);
      if (why && typeof showToast === 'function') showToast(why);
      return;
    }
    if (!blockArmed && isEditEntryKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      openBlockEditor(state.activeTarget, event);
    }
  }

  return {
    close,
    closeSearch,
    getSearchSelectionText,
    // Where the window's search bar is drawn for this viewer: inside a
    // full-screen view, which covers the window; null for the window itself.
    getSearchHost: () => (fullViewState() ? state.scroll : null),
    // The keyboard to the document in a full-screen view, from the terminal
    // shown under it.
    focusFullView: () => { if (fullViewState()) focusViewer(); },
    // The three columns are what is shown (no table over them).
    isColumnView: () => !!state.columnFocus && !state.tableFocus,
    setNotice,
    // The terminal in the view has something else to say in the view's bar
    // (terminalComments.state).
    terminalChanged: () => syncWaiting(),
    // The agent's turn started or ended: a sent edit answered in it gives
    // way once the turn ends (isUnconsumedEditThread).
    agentWorkingChanged: () => { if (state.shell && band.isOpen()) scheduleThreadLayerRender(); },
    // What the window knows of its terminal changed (renderer.js,
    // terminalPassages): a row that waited for its passage may have it.
    terminalPassagesChanged: () => { if (state.shell && band.isOpen()) scheduleThreadLayerRender(); },
    // A press on the terminal beside the document settles a comment being
    // written in it as a click elsewhere in the document does (renderer.js).
    restOpenComment: () => { if (state.shell && band.isOpen()) settleActiveCardForClick(); },
    // On screen, so its bar counts the terminal's comments too (renderer.js,
    // countingView).
    countsWaiting: () => !!state.shell && band.isOpen(),
    // What waits in it, shown or rolled up, for the bars of other places: how
    // many, how many of them can be taken back, and where that is.
    waitingHere() {
      const count = state.shell ? unsentHere() : 0;
      return { count, can: count, name: String(state.resolvedPath || state.filePath || '').split(/[\\/]/).pop() };
    },
    nextWaiting,
    discardWaiting,
    sendWaiting,
    hide: () => band.hide(),
    withdraw: () => band.withdraw(),
    isOpen,
    // Visible on screen — narrower than isOpen(), which also counts the rolled-up
    // band (ownership for mutual exclusion). Search scope keys off this.
    isVisible: () => band.isOpen(),
    isHidden: () => !!state.shell && band.isHidden(),
    navigateSearch,
    open,
    // The thread a reference in the terminal names, in its document.
    showThread: (target) => showThreadAt(target || {}),
    openSearch,
    runSearch,
    toggle: () => band.toggle(),
    // The user asked for something that plays out in the terminal (the
    // review's missing markdown-it-py): a full band drops to show it.
    recede: () => band.recede(),
    // The size chord: the split, and from the split the two pages at full;
    // from a view over them, the split (band.toggleFullSize).
    toggleFullSize: () => (fullViewState() || fullscreenViewer.isOpen()
      ? leaveView({ split: true }) : band.toggleFullSize()),
  };
}

module.exports = {
  createMarkdownViewer,
  documentColumnRoom,
  findMarkdownSearchRanges,
  isPlainCommentKey,
};
