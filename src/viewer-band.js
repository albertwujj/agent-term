// Shared viewer band — the host chrome that BOTH the web/review viewer and the
// markdown viewer sit in. One implementation of: the top-anchored band, its
// golden-ratio sizing + grid-snap, the open/hidden/closed lifecycle and
// transitions, the collapsed frosted handle, the session-hue divider, Esc-to-
// hide, and the bottom bar (a click-to-toggle strip with a ✕ that closes, a
// title slot, and a free slot for viewer-specific widgets).
//
// Deliberately CONTENT- and COMMENT-agnostic: each viewer fills the content slot
// (a <webview> or the markdown article pane) and drops its own widgets into the bar
// slot. Comment-send affordances are buttons in that slot — their clicks
// stopPropagation, so they never toggle the band — which keeps the bar
// interaction identical across viewers and spares the band any comment
// special-case. A future shared comment UI plugs into the same slot.
//
// Sizing: full fills the viewport; golden, the split view, takes `share:
// 'major'` ~62vh (golden major), 'minor' ~38vh. The band's bottom is
// grid-snapped to a terminal row so the row peeking below isn't chopped.
//
// Where a reveal lands. A viewer may have a view of its own over the band's
// page (a document's or a review's three columns, with the terminal beside
// the page), and that view is where a page is worked on: a reveal is for it,
// and the viewer's onShow hook puts it up. The band's own page, at golden
// (the split) and at full, is what the reader asks for by hand, with the
// modifier (toggleFullSize): a reveal made that way tells the hook so.
//
// Automatic moves. Full and rolled up are where the band rests; golden is
// picked by hand to watch the agent, or held for a user who is away. The
// band moves on its own in three cases:
//   - The agent puts new content in (the host's auto-open of a handoff, or
//     the open viewer's doc, threads or review package changing): full,
//     once the agent is through with it (agentWrote). A band the user rolled
//     up by hand stays rolled up until they act on the terminal again, since
//     one turn often writes several times and each write would pull the band
//     back over what they went to read (contentArrived).
//   - The user goes away while the terminal moves on (setUserAway): the band
//     stands no taller than golden until they are back, so they return to
//     the terminal's latest beside the viewer. A full band drops to golden,
//     the agent's content leaves golden where it is, and a reveal lands on
//     it. Their return moves nothing.
//   - The user acts on the terminal, a key or a click: the band rolls up
//     (the host's; withdraw and hide).
// A Send moves nothing: it does not say the user is through reading, and a
// resize re-lays the page under them.
// One invariant covers the automatic moves: none lands while the user is
// typing, in a viewer or in the terminal, so nothing moves the text being
// typed. userIsTyping() is that check; the host registers what typing in the
// terminal means (setTypingProbe) and calls it before its own automatic moves.

const VIEWER_BAND_STYLE_ID = 'viewer-band-style';
const SHARE_FRACTION = { major: 0.62, minor: 0.38 };
// Longer than the md viewer's one-second poll, so edits made back to back
// land as one.
const AGENT_SETTLE_MS = 1500;

// Text entry: where a keystroke lands as text. A focused one inside a band is
// typing on the band's own terms, so the band needs no host probe for it.
function isTextEntry(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  if (el.getAttribute && el.getAttribute('contenteditable') === 'true') return true;
  return el.tagName === 'INPUT' && !/^(?:button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(el.type || '');
}
let typingProbe = null;
function setTypingProbe(fn) { typingProbe = typeof fn === 'function' ? fn : null; }
function userIsTyping() {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (active && active.closest && active.closest('.vb-shell') && isTextEntry(active)) return true;
  try { return !!(typingProbe && typingProbe()); } catch { return false; }
}

// Away: the host's word that the user has left this window while the
// terminal moved on (main.js syncAway: no input here for minutes, and the
// agent printing since). Every band then holds to golden at most; see the
// header. The host also clears it on the user's first input, ahead of
// whatever that input does, so a band they open or resize by hand never
// meets the cap.
let userAway = false;
const awayDrops = new Set();
function setUserAway(on) {
  if (userAway === !!on) return;
  userAway = !!on;
  if (userAway) for (const drop of awayDrops) drop();
}
function userIsAway() { return userAway; }

function ensureBandStyles() {
  if (document.getElementById(VIEWER_BAND_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = VIEWER_BAND_STYLE_ID;
  style.textContent = `
    .vb-shell {
      /* Expanded bar colour; the collapsed hover frost derives from it. */
      --vb-bar: #4a4d53;
      --vb-rest-bar: var(--vb-bar);
      --vb-rest-border: var(--at-hue, rgba(100, 116, 139, 0.85));
      /* Edge-vignette colour: a neutral near-black, so the content's top/bottom edges
         read as a soft dark recess (depth on the light surface). A session-hue tint
         was tried and dropped — it muddied the edge rather than helping. To bring a
         faint tint back, mix a little var(--at-hue) in here. */
      --vb-edge: #0c0c0c;
      position: fixed;
      top: calc(var(--at-chrome-height, 0px) + var(--at-chrome-bottom-gap, 0px) + var(--at-launcher-height, 0px));
      left: 0; right: 0; width: 100vw;
      height: var(--vb-open-h, 62vh);
      min-height: var(--vb-min-h, 280px);
      transform: translateY(-8px);
      opacity: 0;
      /* Closed: inert by construction. The shell stays mounted at its last open
         height, so pointer-events alone is not enough — a descendant that sets
         its own pointer-events would still hit-test through the invisible
         shell, and a focus() call would still land on it. visibility:hidden
         removes it from hit-testing and focus, once the fade has run. */
      visibility: hidden;
      pointer-events: none;
      z-index: 8200;
      display: flex;
      flex-direction: column;
      background: var(--vb-bg, #16181c);
      border: 0;
      box-shadow: 0 7px 14px -3px rgba(0, 0, 0, 0.45);
      overflow: hidden;
      transition: opacity 150ms ease, transform 150ms ease, height 200ms ease,
                  min-height 200ms ease,
                  background-color var(--vb-bg-transition-duration, 320ms) ease,
                  box-shadow 320ms ease,
                  visibility 0s linear 150ms;
    }
    /* Shown and hidden are both visible, differing only in height — so hide/show
       animates as a roll-up/down: the band is top-anchored, so shrinking height
       rides the bottom edge (the bar) up to park as a slim handle. */
    .vb-shell.open, .vb-shell.hidden {
      opacity: 1; visibility: visible; pointer-events: auto; transform: translateY(0);
      transition-delay: 0s; /* visible at once; the delay is for closing only */
    }
    .vb-shell.hidden {
      height: var(--vb-collapsed-h, 26px);
      min-height: 0;
      background: transparent;   /* let the bar's hover-blur sample the terminal */
      transform: none;
      box-shadow: none;
    }
    .vb-shell.hidden .vb-content { pointer-events: none; }
    .vb-shell.hidden .vb-bar {
      --vb-rest-bar: transparent;
      flex-basis: var(--vb-collapsed-h, 26px);
      /* Park the ✕ at the right corner — the whole strip is the click-to-expand
         target, so a centered ✕ is easy to hit by mistake (it closes, not expands). */
      justify-content: flex-end;
      background: transparent;   /* invisible resting strip; reach for the top edge */
      border-top-width: 0;
    }
    .vb-shell.hidden .vb-bar:hover {
      background: color-mix(in srgb, color-mix(in srgb, var(--vb-bar) 50%, #000) 72%, transparent);
      backdrop-filter: blur(12px) saturate(1) brightness(1);
      -webkit-backdrop-filter: blur(12px) saturate(1) brightness(1);
    }
    .vb-shell.hidden .vb-bar-left, .vb-shell.hidden .vb-bar-right,
    .vb-shell.hidden .vb-title { display: none; }
    .vb-shell.hidden .vb-close {
      /* Keep the lower bar's button size: auto shrinks the hit target to the
         glyph and shifts its centre towards the window edge when rolled up. */
      margin: 0; padding: 0; border: none; background: transparent;
      color: #aab1ba; font-size: 12px; line-height: 1;
      opacity: 0; transition: opacity 160ms ease, color 160ms ease;
    }
    .vb-shell.hidden .vb-bar:hover .vb-close { opacity: 1; }
    .vb-shell.hidden .vb-close:hover { background: transparent; color: #d0d5db; }
    /* Open: expand the chrome hue divider into a gradient band at the viewport's
       top edge; collapsed/closed, it reverts to the quiet 1px line. */
    body:has(.vb-shell.open) .at-chrome-hue-divider {
      height: 6px;
      background: linear-gradient(to top, var(--at-hue, #1c1c1c), transparent);
    }
    /* While a viewer band is OPEN, the terminal is the secondary pane — so recede
       it: pull it gently toward grey (contrast down, a touch brighter) to ease the
       dark↔light contrast with the bright viewer and read it as backgrounded. Only
       when fully open (hidden/closed reverts, since the terminal is primary again);
       animated by the transition. Tune --vb-term-dim (0 = off, ~0.2 = strong) — keep
       it subtle so the live tail stays legible at a glance. */
    :root { --vb-term-dim: 0.22; }
    #terminal { transition: filter 240ms ease; }
    body:has(.vb-shell.open) #terminal {
      filter: contrast(calc(1 - var(--vb-term-dim) * 0.8))
              brightness(calc(1 + var(--vb-term-dim) * 0.5));
    }
    .vb-bar {
      flex: 0 0 26px;
      display: flex; align-items: center; gap: 4px; padding: 0 8px;
      /* A medium grey bridging the (light) content above and the dark terminal
         below; the hue accents the TOP (content|bar) seam, the bottom melts
         into the terminal. */
      background: var(--vb-bar);
      border-top: 1px solid var(--at-hue, rgba(100, 116, 139, 0.85));
      /* Crisp bottom edge so the bar reads as a distinct strip instead of melting
         into the dimmed (greyed) terminal below it. */
      border-bottom: 1px solid rgba(0, 0, 0, 0.4);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      /* The bar is the band's bottom edge: a click moves the band (see
         bindBarGestures). */
      user-select: none; cursor: pointer;
      backdrop-filter: blur(0px) saturate(1) brightness(1);
      -webkit-backdrop-filter: blur(0px) saturate(1) brightness(1);
      transition: background-color 280ms ease, border-color 280ms ease,
                  backdrop-filter 280ms ease, flex-basis 200ms ease;
    }
    /* Hover lightens the bar; it names its click in the hover hint. */
    .vb-bar.vb-hot { background-color: #55585e; }
    /* A quiet trace of the existing blue flash, held until the changed
       content is displayed. The rolled-up handle stays findable afterwards. */
    .vb-shell.vb-unseen .vb-bar {
      --vb-rest-bar: color-mix(in srgb, var(--vb-bar) 92%, #2c517f);
      --vb-rest-border: color-mix(in srgb, var(--vb-bar) 65%, #58a6ff);
      background: var(--vb-rest-bar);
      box-shadow: inset 0 2px var(--vb-rest-border);
    }
    .vb-shell.hidden.vb-unseen .vb-bar {
      --vb-rest-bar: color-mix(in srgb, #26313f 65%, transparent);
    }
    .vb-shell.vb-unseen .vb-bar.vb-hot { background: #55585e; }
    /* Rolled up over something of the user's that is not sent yet (the
       viewer says so, setUnsent): the handle, which is nothing at rest,
       flashes for as long as that is so, in the amber the md viewer marks
       unsent work with. The refresh flash is the agent's: three pulses, in
       blue. This one is a reminder that waits, so it is slower and softer
       and does not stop; under the pointer it is the handle as it hovers.
       Where motion is not wanted it is the amber, at rest. */
    .vb-shell.hidden.vb-unsent .vb-bar:not(:hover) { animation: vb-unsent-bar 3600ms ease-in-out infinite; }
    /* The agent's flash is the news: its three pulses first, then the
       reminder goes on. */
    .vb-shell.hidden.vb-unsent.vb-refreshed .vb-bar:not(:hover) {
      animation: vb-unsent-bar 3600ms ease-in-out 9000ms infinite, vb-refresh-bar 3000ms ease-out 3;
    }
    /* From the handle as it rests (nothing, or the trace of unseen content)
       to the amber and back. */
    @keyframes vb-unsent-bar {
      50% { background: color-mix(in srgb, #9a6700 60%, transparent); box-shadow: inset 0 2px #d4a72c; }
    }
    @media (prefers-reduced-motion: reduce) {
      .vb-shell.hidden.vb-unsent .vb-bar:not(:hover) {
        animation: none; background: color-mix(in srgb, #9a6700 45%, transparent); box-shadow: inset 0 2px #d4a72c;
      }
    }
    /* At golden the bar reaches up past itself (REACH_PX) into a viewer whose
       page ends in an empty margin (reachAbove: the doc's), so it is easy to
       hit. Not over a review or web page, whose bottom edge is live (its
       scrollbar included). The reach stands down while the user writes in
       the band: an edit's bubble can pin itself into that margin. */
    .vb-reach-above {
      position: fixed; left: 0; right: 0; z-index: 8201; cursor: pointer; display: none;
    }
    .vb-reach-above.on { display: block; }
    body:has(.vb-shell textarea:focus, .vb-shell [contenteditable="true"]:focus) .vb-reach-above {
      pointer-events: none;
    }
    .vb-shell.hidden .vb-bar.vb-hot {
      background: color-mix(in srgb, color-mix(in srgb, var(--vb-bar) 50%, #000) 72%, transparent);
      backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
    }
    .vb-bar-left { display: flex; align-items: center; gap: 4px; }
    .vb-bar-right { display: flex; align-items: center; gap: 4px; }
    .vb-btn {
      width: 22px; height: 18px;
      display: inline-flex; align-items: center; justify-content: center;
      border: 1px solid #696c72; border-radius: 4px;
      background: #5a5d63; color: #dadee3;
      cursor: pointer; font-size: 11px; line-height: 1; padding: 0;
      transition: background-color 200ms ease, color 200ms ease, border-color 200ms ease;
    }
    .vb-btn:hover { background: #63666c; }
    .vb-btn:disabled { opacity: 0.4; cursor: default; }
    .vb-btn[hidden] { display: none; }
    .vb-btn.vb-copy-content { width: auto; padding: 0 9px; }
    .vb-title {
      flex: 1 1 auto; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      color: #dadee3; font-size: 11px; font-weight: 500; line-height: 14px;
      padding: 0 4px;
      pointer-events: none; /* clicks fall through to the toggle strip */
      transition: color 280ms ease, opacity 220ms ease;
    }
    .vb-close { margin-left: auto; }
    .vb-shell.vb-full:not(.hidden) .vb-btn.vb-close { display: none; }
    /* At full the band is the window's page, down to its bottom edge
       (maxOpenHeight), and its bar is the window's bottom bar: the one the
       full views have (src/full-view.js, .md-full-view-bar) in height,
       ground, buttons and type, so going from the two pages to the three
       columns and back changes what is over the bar and not the bar. At the
       edge it is where a pointer thrown down lands. (Until 2026-12-09 it was
       the split view's bar, smaller and lighter, over a sliver of the
       terminal down to the edge.) */
    .vb-shell.vb-full:not(.hidden) { --vb-bar: #30343c; }
    .vb-shell.vb-full:not(.hidden) .vb-bar {
      /* The hue's line is over it: a pixel under the buttons as well keeps
         them level with the full views'. */
      flex-basis: 32px; gap: 10px; padding: 0 10px 1px; border-bottom: 0;
      font: 13px system-ui, sans-serif;
    }
    .vb-shell.vb-full:not(.hidden) .vb-bar.vb-hot { background: #3a3f48; }
    .vb-shell.vb-full:not(.hidden) :is(.vb-bar-left, .vb-bar-right) { gap: 10px; }
    .vb-shell.vb-full:not(.hidden) .vb-btn {
      width: auto; height: auto; padding: 3px 9px;
      border-color: #696f79; background: #454b55; color: #f0f2f5;
      font: inherit; line-height: 15px;
    }
    .vb-shell.vb-full:not(.hidden) .vb-btn:hover { background: #565e6a; }
    .vb-shell.vb-full:not(.hidden) :is(.vb-title, .vb-hover-hint) { font-size: 12px; line-height: 15px; }
    .vb-shell.vb-full:not(.hidden) .vb-title { padding: 0 2px; color: #c3c8d0; }
    .vb-shell.vb-full:not(.hidden) .vb-bar-left:empty { display: none; }
    /* The armed-state key guide, of a document and of a review's page
       (markdown-viewer.js showHint, web-viewer.js setHint). While it is up it is the bar's news and the
       filename is already known, so the guide takes the title's brightness and
       the title yields (below). It arrives lit and settles over one pass: the
       whole strip lifts a shade and the text eases down from white, without
       hue and without repeating, so the onset registers from the periphery
       (which picks up a full-width luminance change long before it resolves
       12px text) while the resting state stays quiet. Re-arming with the guide
       already up changes no computed style across a frame, so the settle plays
       only when the guide newly appears. */
    .md-bar-hint {
      display: none;
      color: #dadee3;
      font-size: 12px;
      line-height: 1;
      white-space: nowrap;
      user-select: none;
      padding: 0 6px;
    }
    .md-bar-hint.on {
      display: inline-block;
      animation: md-bar-hint-settle 900ms ease-out 1;
    }
    .vb-shell:has(.md-bar-hint.on) .vb-bar { animation: md-bar-arm-settle 900ms ease-out 1; }
    .vb-shell:has(.md-bar-hint.on) .vb-title { color: #9aa1a9; }
    @keyframes md-bar-hint-settle {
      0% { color: #ffffff; }
      100% { color: #dadee3; }
    }
    @keyframes md-bar-arm-settle {
      0% { background: #5c5f66; }
      100% { background: var(--vb-bar); }
    }
    @media (prefers-reduced-motion: reduce) {
      .md-bar-hint.on, .vb-shell:has(.md-bar-hint.on) .vb-bar { animation: none; }
    }
    /* What a click on the bar does, shown in the bar a beat after the pointer
       arrives: the OS tooltip takes about a second, too slow for a control
       whose action depends on where you are on it. */
    .vb-hover-hint {
      display: none; flex: 0 0 auto; padding: 0 8px;
      color: #f2f4f7; font-size: 11px; font-weight: 500; line-height: 14px;
      white-space: nowrap; pointer-events: none;
    }
    .vb-hover-hint.on { display: block; }
    /* min-height:0 lets the content shrink to 0 as the band rolls up; without it
       the flex default keeps a sliver showing and clips the bar. */
    .vb-content { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; width: 100%;
      position: relative; }
    /* Edge vignette — a soft, neutral dark inner-shadow at the top AND bottom of
       the content slot, so the page tucks into shadow at its edges (depth / a polished
       frame). On the SHARED band as an OVERLAY (not a blur), so it works for every
       viewer — md DOM and the web/diff <webview> alike (paint composites over the
       guest; a backdrop-filter could not). Every stop is the SAME colour
       (var(--vb-edge)) with only alpha stepping down to 0 (ending at "transparent"),
       so the dark veil fades fully out — no leftover colour band. The alpha steps
       ease out over many stops (26→16→9→4→1→0) so there's no visible step/band. Only while
       open (the collapsed handle has no content to frame). Tune --vb-edge / alphas /
       the 22px height. */
    .vb-shell.open .vb-content::before,
    .vb-shell.open .vb-content::after {
      content: '';
      position: absolute; left: 0; right: 0;
      height: 14px;
      pointer-events: none;
      z-index: 5;
    }
    .vb-shell.open .vb-content::before {
      top: 0;
      background: linear-gradient(to bottom,
        color-mix(in srgb, var(--vb-edge) 26%, transparent) 0%,
        color-mix(in srgb, var(--vb-edge) 16%, transparent) 18%,
        color-mix(in srgb, var(--vb-edge) 9%, transparent) 38%,
        color-mix(in srgb, var(--vb-edge) 4%, transparent) 60%,
        color-mix(in srgb, var(--vb-edge) 1%, transparent) 80%,
        transparent 100%);
    }
    .vb-shell.open .vb-content::after {
      bottom: 0;
      background: linear-gradient(to top,
        color-mix(in srgb, var(--vb-edge) 26%, transparent) 0%,
        color-mix(in srgb, var(--vb-edge) 16%, transparent) 18%,
        color-mix(in srgb, var(--vb-edge) 9%, transparent) 38%,
        color-mix(in srgb, var(--vb-edge) 4%, transparent) 60%,
        color-mix(in srgb, var(--vb-edge) 1%, transparent) 80%,
        transparent 100%);
    }
    /* Snap — hide/show is a mode switch (terminal ⇄ terminal+viewer), so it lands
       instantly, like a tab change; the class is on for only a couple of frames
       around the state flip. golden↔full resizes stay animated (they reshape a
       surface the eye is already on, where continuity helps). */
    .vb-shell.vb-snap, .vb-shell.vb-snap *,
    body:has(.vb-shell.vb-snap) #terminal { transition: none !important; }
    /* Refresh flash — a viewer pulses the band (shell glow + bar/title flash) to
       signal it just reloaded / re-rendered. Simple viewers call flash(); md drives
       .vb-refreshed itself as a pulse-until-its-new-content-lands. Animates against
       the band's own base values above, so it reads on any viewer theme. */
    .vb-shell.vb-refreshed { animation: vb-refresh-shell 3000ms ease-out 3; }
    .vb-shell.vb-refreshed .vb-bar { animation: vb-refresh-bar 3000ms ease-out 3; }
    .vb-shell.vb-refreshed .vb-title { animation: vb-refresh-text 3000ms ease-out 3; }
    /* Rolled up, the shell's shadow pulse has no body to frame — the bar's flash
       alone lights the (normally invisible) handle strip, which IS the hidden-state
       announcement: content changed behind this handle. */
    .vb-shell.hidden.vb-refreshed { animation: none; }
    @keyframes vb-refresh-shell {
      0%, 100% { box-shadow: 0 7px 14px -3px rgba(0, 0, 0, 0.45); }
      38% {
        box-shadow:
          inset 0 8px 16px rgba(12, 12, 12, 0.34),
          inset 0 -8px 16px rgba(12, 12, 12, 0.34),
          0 10px 28px rgba(0, 0, 0, 0.20);
      }
    }
    @keyframes vb-refresh-bar {
      0%, 100% { background: var(--vb-rest-bar); border-top-color: var(--vb-rest-border); }
      16% { background: #2c517f; border-top-color: rgba(88, 166, 255, 1); }
      40% { background: #26313f; border-top-color: rgba(56, 139, 253, 0.9); }
    }
    @keyframes vb-refresh-text {
      0%, 100% { color: #dadee3; }
      18% { color: #ffffff; }
      40% { color: #cfe4ff; }
    }
  `;
  document.head.appendChild(style);
}

// onClose / onShow / onHide are content hooks; getTerminalGrid → { top, cellHeight }
// for grid-snap. The returned api exposes the DOM the viewer fills (content, barLeft,
// titleEl) plus the lifecycle the viewer drives.
function createViewerBand({
  name = 'viewer',
  share = 'major',
  bg = null,
  minHeight = 280,
  closeTitle = 'Close',
  escToHide = true,   // false → the viewer drives Esc itself (e.g. md cancels an
                      // open comment card first, then hides via its own handler)
  keepsEsc,           // (event) → true where an Esc is not the band's to take
                      // (the terminal shown beside the viewer's page)
  getTerminalGrid,
  onClose,
  onShow,
  onHide,
  focusTerminal,      // where the keyboard goes when the band rolls up or closes
                      // while holding focus (a click in the band lands focus on
                      // its shell, a bar button, a composer, a webview guest)
  reachAbove: reachesAbove = false, // the content's bottom edge is an empty
                      // margin the bar may reach into (see .vb-reach-above)
  settleMs = AGENT_SETTLE_MS, // how long writes that end no wait rest before
                      // the band moves for them: longer than the viewer's poll
  onAgentContent,     // (moved) once a wait on the agent's writes ends:
                      // contentArrived's answer, or null when the user's
                      // own move or a Send ended it first (agentWrote)
  viewNames,          // () → { first, pages }: what the bar's hint calls the
                      // view a reveal lands in and the band's own page, for a
                      // viewer with a view over the page ('three columns',
                      // 'two columns'); without one both are the full size
} = {}) {
  let shell = null;
  let bar = null;
  let barLeft = null;
  let barRight = null;
  let content = null;
  let titleEl = null;
  let state = 'closed'; // 'closed' | 'hidden' | 'open'
  let sizeMode = 'full'; // open-height target: 'golden' (the major share) | 'full' (viewport)
  const fraction = SHARE_FRACTION[share] || SHARE_FRACTION.major;
  // Rolled up by the user's hand: the agent's content leaves it rolled up
  // until the user acts on the terminal (withdraw) or brings it back.
  let heldUp = false;
  // Writing in a guest page (a review's composer), which the host's focus
  // check cannot see into: the viewer reports it (setWriting).
  let guestWriting = false;

  // The band overlays the terminal, so its bottom edge is where visible terminal
  // starts. Anything the host anchors to a terminal row (the type-to-comment
  // pill, queued comment cards) has to re-check itself whenever that edge moves —
  // announce it rather than have the host poll. Content-agnostic, like the rest
  // of the band: listeners read the geometry off the DOM themselves.
  function emitGeometryChange() {
    // The document's own constructor, not the bare global: under jsdom the two
    // are different realms and dispatchEvent rejects a foreign Event.
    const { CustomEvent } = document.defaultView;
    document.dispatchEvent(new CustomEvent('viewer-band-geometry', {
      detail: { name, state },
    }));
  }

  function makeBtn(label, title, onClick) {
    const btn = document.createElement('button');
    btn.className = 'vb-btn';
    btn.title = title;
    btn.textContent = label;
    // Don't let a bar-widget click bubble to the bar's toggle handler. The
    // event goes along so a widget can offer a modifier-click variant.
    btn.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
    return btn;
  }

  function makeCopyBtn(subject, title, write) {
    let label = '';
    let timer = null;
    let request = 0;
    const button = makeBtn('', title, copy);
    setLabel(subject);

    function setLabel(nextSubject, description = title) {
      label = nextSubject ? `⧉ ${nextSubject}` : '⧉';
      button.classList.toggle('vb-copy-content', !!nextSubject);
      button.setAttribute('aria-label', nextSubject ? `Copy ${nextSubject}` : title);
      button.title = description;
      if (timer === null) button.textContent = label;
    }

    function reset() {
      request++;
      clearTimeout(timer);
      timer = null;
      button.textContent = label;
    }

    // A writer can return its own confirmation or false when there was nothing to copy.
    async function copy(event) {
      reset();
      const current = request;
      let feedback;
      try {
        feedback = await write(event);
      } catch {
        feedback = '✕';
      }
      if (current !== request || feedback === false) return;
      button.textContent = feedback || '✓';
      timer = setTimeout(reset, 1400);
    }

    return { button, copy, reset, setLabel };
  }

  function mount() {
    if (shell) return api;
    ensureBandStyles();
    shell = document.createElement('div');
    shell.className = `vb-shell vb-${name}`;
    if (bg) shell.style.setProperty('--vb-bg', bg);
    shell.style.setProperty('--vb-min-h', `${minHeight}px`);

    content = document.createElement('div');
    content.className = 'vb-content';

    bar = document.createElement('div');
    bar.className = 'vb-bar';

    barLeft = document.createElement('div');
    barLeft.className = 'vb-bar-left';

    titleEl = document.createElement('div');
    titleEl.className = 'vb-title';

    barRight = document.createElement('div');
    barRight.className = 'vb-bar-right';

    const closeBtn = makeBtn('✕', closeTitle, () => close());
    closeBtn.classList.add('vb-close');
    // At full the bar has no button out: a click on it rolls the band up
    // to the terminal, keeping the page, as Esc does, and its hover says so.
    // The view a button there offers is the three columns, where the
    // terminal is beside the page. (A button to the terminal alone was at
    // the bar's end until 2026-12-10.) The page is closed (✕) from the split
    // view and from the rolled-up handle, where the terminal is in sight.

    // barRight rides between the title and the ✕: a right-side slot for widgets
    // that should sit apart from the (left-aligned) title, e.g. a "copy body".
    hintEl = document.createElement('div');
    hintEl.className = 'vb-hover-hint';
    bar.append(barLeft, titleEl, hintEl, barRight, closeBtn);
    // A click on the bar moves the band; see bindBarGestures.
    bindBarGestures();

    shell.append(content, bar); // content above the bottom bar
    document.body.appendChild(shell);
    return api;
  }

  // Snap a target height so the band's BOTTOM lands on a terminal row boundary.
  function gridSnapHeight(targetPx, minRows) {
    if (typeof getTerminalGrid !== 'function' || !shell) return targetPx;
    let grid;
    try { grid = getTerminalGrid(); } catch { return targetPx; }
    const cell = grid && grid.cellHeight;
    if (!cell || cell <= 0 || !Number.isFinite(cell)) return targetPx;
    const shellTop = shell.getBoundingClientRect().top;
    const rows = Math.max(minRows || 1, Math.round((shellTop + targetPx - grid.top) / cell));
    return Math.round(grid.top + rows * cell - shellTop);
  }
  function collapsedHeight() { return gridSnapHeight(26, 1); }
  // The golden major share (the split view).
  function goldenHeight() {
    const vh = window.innerHeight || 800;
    const shellTop = shell ? shell.getBoundingClientRect().top : 0;
    return gridSnapHeight(Math.max(minHeight, Math.min(vh * fraction, vh - shellTop - 42)), 6);
  }
  // Full: down to the window's bottom edge, so the bar is the window's
  // bottom bar. offsetTop, not the bounding box: the band slides in by a
  // transform.
  function maxOpenHeight() {
    const vh = window.innerHeight || 800;
    return Math.round(vh - (shell ? shell.offsetTop : 0));
  }
  function openHeight() { return sizeMode === 'full' ? maxOpenHeight() : goldenHeight(); }

  // Keep the semantic size state on the shell as well as in JS. Viewers can use
  // this to adapt their presentation while the shared height transition runs
  // (the markdown viewer, for example, lifts its muted split-view palette when
  // the terminal is no longer visible). Read layout first, then update the class
  // and height without a layout read between them so both transitions start in
  // the same style change.
  function applyOpenSize() {
    const height = openHeight();
    shell.classList.toggle('vb-full', sizeMode === 'full');
    shell.style.setProperty('--vb-open-h', height + 'px');
    syncBarTargets();
  }

  // Run a state flip with transitions off (see .vb-snap). Two frames before
  // re-arming: the first paints the snapped state, the second guarantees the
  // transition styles return only after that paint.
  function snap(change) {
    shell.classList.add('vb-snap');
    change();
    const raf = window.requestAnimationFrame || ((cb) => setTimeout(cb, 16));
    raf(() => raf(() => { if (shell) shell.classList.remove('vb-snap'); }));
  }

  // A band that leaves the screen must not keep the keyboard: focus inside it
  // (the shell itself, a bar button, a composer, a webview guest) would make the
  // window read as frozen — every key lands on something that is no longer
  // there. Hand it to the terminal, the one surface always underneath.
  function releaseFocus() {
    if (!shell || typeof focusTerminal !== 'function') return;
    const active = document.activeElement;
    if (!active || !shell.contains(active)) return;
    try { focusTerminal(); } catch {}
  }

  // Every reveal lands full, except a page opened over the split, which keeps
  // it, and one made while the user is away, which lands on the split.
  function open() {
    mount();
    dropAgentWait();
    if (!(state === 'open' && sizeMode === 'golden')) sizeMode = userAway ? 'golden' : 'full';
    heldUp = false;
    setUnsent(false); // said of a band rolled up; the viewer says it again at the next roll-up
    applyOpenSize();
    shell.classList.remove('hidden');
    shell.classList.add('open');
    state = 'open';
    syncBarTargets();
    emitGeometryChange();
  }
  // Roll up to just the bar handle, keeping content alive so showing is
  // instant. By the user's hand (Esc, the bar, the chord, a click on the
  // terminal), so the agent's content leaves it rolled up.
  function hide() {
    if (state !== 'open') return;
    dropAgentWait();
    heldUp = true;
    rollUp();
  }
  // The user acted on the terminal (a key, To prompt): roll up, free to come
  // back with the agent's next content, which answers what they did there.
  function withdraw() {
    heldUp = false;
    if (state === 'open') rollUp();
  }
  function rollUp() {
    sizeMode = 'full'; // the next reveal lands full
    snap(() => {
      shell.classList.remove('vb-full');
      shell.style.setProperty('--vb-collapsed-h', collapsedHeight() + 'px');
      shell.classList.remove('open');
      shell.classList.add('hidden');
    });
    state = 'hidden';
    syncBarTargets();
    releaseFocus();
    emitGeometryChange();
    if (typeof onHide === 'function') onHide();
    // The viewer's hook may have put the terminal back where the handle
    // snaps to (a view over the window, left with the band): the handle is
    // on the grid that is there now.
    const snapped = collapsedHeight() + 'px';
    if (state === 'hidden' && shell.style.getPropertyValue('--vb-collapsed-h') !== snapped) {
      shell.style.setProperty('--vb-collapsed-h', snapped);
      emitGeometryChange();
    }
  }
  // byAgent: shown for the agent's content (contentArrived), not by the
  // user's hand; the viewer's hook is told, since the keyboard is where the
  // user left it. keepKeyboard: shown from somewhere that keeps it (a
  // thread's reference pressed in the terminal). pages: shown for the
  // band's own page, by hand (toggleFullSize), not for the viewer's view over it.
  let showingForAgent = false;
  let showingPages = false;
  function show({ keepKeyboard = false } = {}) {
    if (state !== 'hidden') return;
    heldUp = false;
    if (userAway) sizeMode = 'golden';
    snap(() => {
      applyOpenSize();
      shell.classList.remove('hidden');
      shell.classList.add('open');
    });
    state = 'open';
    syncBarTargets();
    emitGeometryChange();
    if (typeof onShow === 'function') onShow({ byAgent: showingForAgent, keepKeyboard: keepKeyboard === true, pages: showingPages });
  }
  function toggle() {
    dropAgentWait();
    if (state === 'open') hide();
    else if (state === 'hidden') show();
  }
  // Land the band on an open size ('golden' | 'full'), from open or the handle.
  function applySize(name) {
    sizeMode = name === 'full' ? 'full' : 'golden';
    if (state === 'hidden') show();          // show() applies the size it was just given
    else { applyOpenSize(); emitGeometryChange(); }
  }
  // The band's own page, asked for by hand (a modifier-click on a bar, the
  // size chord): the split, and from the split the page at full. So the
  // modifier is the split wherever it is pressed, and pressed again there
  // it is the page's other size. Out of the roll-up the viewer's hook is
  // told the reveal is for the page (showingPages). (For some hours of
  // 2026-12-11 it was the page at full first, and the split from there:
  // from a viewer's three columns that was what their own button to the
  // page does.)
  function toggleFullSize() {
    if (state === 'closed' || !shell) return;
    dropAgentWait();
    if (state === 'open' && sizeMode === 'golden') { applySize('full'); return; }
    showingPages = true;
    try { applySize('golden'); } finally { showingPages = false; }
  }
  // The page, for a viewer that has just left its own view over the band
  // for it: at full (the view's button to the page), or at the split (the
  // modifier pressed there).
  function pagesFull() {
    if (state !== 'open' || sizeMode === 'full') return;
    dropAgentWait();
    applySize('full');
  }
  function pagesSplit() {
    if (state !== 'open' || sizeMode === 'golden') return;
    dropAgentWait();
    applySize('golden');
  }
  function isFull() { return state === 'open' && sizeMode === 'full'; }

  // A Send hands the turn to the agent and leaves the band where it is: the
  // user may be reading on. It ends a wait on the agent's earlier writes,
  // which are the user's now.
  function userSent() { dropAgentWait(); }
  // The user asked for something that plays out in the terminal while the
  // viewer waits on it (md's runbook clone): a full band drops to golden so
  // the terminal shows it.
  function recede() {
    dropAgentWait();
    if (isFull()) applySize('golden');
  }
  // The user went away while the terminal moved on (setUserAway): a full band
  // drops to golden, where they find the terminal's latest when they return.
  // The agent's wait runs on; its content will leave the split as it is.
  function awayDrop() {
    if (!isFull() || guestWriting || userIsTyping()) return;
    applySize('golden');
  }
  awayDrops.add(awayDrop);
  // The agent put new content in the viewer: show it full. Never over the
  // user's typing, nor out of a roll-up by hand. Says what it did, so the
  // viewer can bring the content into view where the user was not reading:
  // 'revealed' (out of the roll-up), 'grown' (from the split), or null.
  // While the user is away the split is as tall as the band stands: it stays
  // as it is, and a reveal lands on it.
  function contentArrived() {
    if (state === 'closed' || isFull()) return null;
    if (state === 'hidden' && heldUp) return null;
    if (guestWriting || userIsTyping()) return null;
    if (userAway && state === 'open') return null;
    const from = state;
    showingForAgent = true;
    try { applySize(userAway ? 'golden' : 'full'); } finally { showingForAgent = false; }
    return from === 'hidden' ? 'revealed' : 'grown';
  }
  function setWriting(on) { guestWriting = !!on; }

  // The agent writes a turn in steps: thread by thread, its edit and then
  // its answer (contract.md), so its first write is seldom the whole of it.
  // The band moves for the agent's content once the agent is through: no
  // thread the user sent still waits on its answer (`waiting`, the viewer's
  // read of its thread store). A status that leaves none waiting is the
  // agent's last write of the round (`final`), so the band moves at once;
  // other writes rest for settleMs first, so a burst of edits that answers
  // no thread lands as one. Until
  // then each write shows where the band is, in the split or as the handle's
  // flash. The user moving the band, or a Send, ends the wait: what came in
  // before it is theirs now. A key in the terminal leaves it running (a
  // permission prompt's answer is part of the agent's turn); the typing
  // itself holds the move.
  let agentWaitPending = false;
  let agentSettleTimer = null;
  function agentWrote({ waiting = false, final = false } = {}) {
    if (state === 'closed') return;
    agentWaitPending = true;
    clearTimeout(agentSettleTimer);
    agentSettleTimer = waiting ? null : setTimeout(agentSettled, final ? 0 : settleMs);
  }
  function agentSettled() {
    agentSettleTimer = null;
    agentWaitPending = false;
    const moved = contentArrived();
    if (typeof onAgentContent === 'function') onAgentContent(moved);
  }
  function dropAgentWait() {
    clearTimeout(agentSettleTimer);
    agentSettleTimer = null;
    if (!agentWaitPending) return;
    agentWaitPending = false;
    if (typeof onAgentContent === 'function') onAgentContent(null);
  }

  // Bar gestures, the same wherever the bar is. A click leaves for the
  // terminal alone: the band rolls up. A Cmd-click (Ctrl-click off macOS)
  // is the band's own page at the split, and from the split at full
  // (toggleFullSize).
  // The rolled-up handle has nothing to roll up: a click on it is the
  // reveal, which lands in the viewer's view (see the header). A viewer's
  // view over the band has a bar of its own with the same two gestures
  // (src/full-view.js, bindViewBar). The terminal below golden rolls the
  // band up too (the host's). (Until 2026-12-11 a click went to the next
  // size, full from golden, and the modifier to the other one left.)
  // At golden a strip of the viewer's empty bottom margin, where the viewer
  // has one, joins the bar (.vb-reach-above); at full the bar is at the
  // window's edge, where a pointer thrown down lands anyway.
  // Hover lightens the bar and names its click. A step moves the bar out from
  // under the pointer, so clicks off the bar just after one (the rest of a
  // habitual double-click) are swallowed rather than landing on the doc or
  // the terminal. Clicks stopPropagation so they never reach the comment
  // gesture on the terminal text behind the bar; widgets (.vb-btn) stop their
  // own.
  const REACH_PX = 20;
  const HINT_DELAY_MS = 150;
  const STEP_SETTLE_MS = 400;
  const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
  const MOD_CLICK = IS_MAC ? '⌘-click' : 'Ctrl-click';
  let lastStepAt = 0;
  let reachAbove = null;
  let hintEl = null;
  let hintTimer = null;
  function onBarClick(e) {
    dropAgentWait();
    lastStepAt = Date.now();
    setHot(false);
    if (e && (e.metaKey || e.ctrlKey)) toggleFullSize();
    else if (state === 'hidden') applySize('full');
    else hide();
  }
  // A viewer's view over the band was left by a press on its own bar: the
  // rest of a habitual double-click is swallowed, as after a press here.
  function stepped() { lastStepAt = Date.now(); }
  const onBarTarget = (el) => !!(el && el.closest && el.closest('.vb-bar, .vb-reach-above'));
  // Hover: lighten the bar and say what a click does, in one grammar
  // everywhere: each gesture named, then the view it goes to.
  function barWords() {
    let names = null;
    try { names = typeof viewNames === 'function' ? viewNames() : null; } catch {}
    const first = (names && names.first) || 'full size';
    const pages = (names && names.pages) || 'full size';
    if (state === 'hidden') return `Click: ${first} · ${MOD_CLICK}: split view`;
    return `Click: terminal only · ${MOD_CLICK}: ${sizeMode === 'golden' ? pages : 'split view'}`;
  }
  function setHot(on) {
    if (!bar) return;
    const hot = !!on && (state === 'open' || state === 'hidden');
    bar.classList.toggle('vb-hot', hot);
    showHint(hot ? barWords() : '');
  }
  // The in-bar hint: after HINT_DELAY_MS on first arrival; gone the moment
  // the pointer leaves.
  function showHint(text) {
    if (!hintEl) return;
    if (!text) {
      clearTimeout(hintTimer);
      hintTimer = null;
      hintEl.classList.remove('on');
      return;
    }
    hintEl.textContent = text;
    if (hintEl.classList.contains('on') || hintTimer) return;
    hintTimer = setTimeout(() => { hintTimer = null; hintEl.classList.add('on'); }, HINT_DELAY_MS);
  }
  function barTarget(cls) {
    const el = document.createElement('div');
    el.className = cls;
    el.addEventListener('pointerenter', () => setHot(true));
    el.addEventListener('pointerleave', (e) => { if (!onBarTarget(e.relatedTarget)) setHot(false); });
    el.addEventListener('click', (e) => { e.stopPropagation(); onBarClick(e); });
    el.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); });
    document.body.appendChild(el);
    return el;
  }
  // Every size change runs through here, so it also drops a hover the change
  // has left behind.
  function syncBarTargets() {
    if (!shell) return;
    setHot(false);
    if (!reachAbove && reachesAbove) reachAbove = barTarget('vb-reach-above');
    // offsetTop, not the bounding box: the band slides in by a transform.
    const bottom = () => shell.offsetTop + (parseFloat(shell.style.getPropertyValue('--vb-open-h')) || openHeight());
    const golden = state === 'open' && sizeMode !== 'full';
    if (reachAbove) {
      reachAbove.classList.toggle('on', golden);
      if (golden) {
        reachAbove.style.top = (bottom() - (bar.offsetHeight || 26) - REACH_PX) + 'px';
        reachAbove.style.height = REACH_PX + 'px';
      }
    }
  }

  function bindBarGestures() {
    bar.addEventListener('pointermove', (e) => {
      setHot(!(e.target.closest && e.target.closest('.vb-btn')));
    });
    bar.addEventListener('pointerleave', (e) => { if (!onBarTarget(e.relatedTarget)) setHot(false); });
    bar.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('.vb-btn')) return;
      e.stopPropagation();
      onBarClick(e);
    });
    // A double-click is two clicks, each acting; it must not reach the doc's
    // own double-click (select a word) behind the bar.
    bar.addEventListener('dblclick', (e) => {
      if (e.target.closest && e.target.closest('.vb-btn')) return;
      e.preventDefault();
      e.stopPropagation();
    });
    const swallowStray = (e) => {
      if (Date.now() - lastStepAt > STEP_SETTLE_MS || onBarTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick']) {
      document.addEventListener(type, swallowStray, true);
    }
  }
  // Full dismiss; the viewer's onClose frees content (GC the webview, etc.).
  function close() {
    dropAgentWait();
    if (state === 'closed' || !shell) return;
    sizeMode = 'full'; // the next open is a fresh reveal, at full
    heldUp = false;
    guestWriting = false;
    setUnseen(false);
    setUnsent(false);
    shell.classList.remove('open', 'hidden', 'vb-full');
    state = 'closed';
    syncBarTargets();
    releaseFocus();
    emitGeometryChange();
    if (typeof onClose === 'function') onClose();
  }
  function isOpen() { return state === 'open'; }
  function isHidden() { return state === 'hidden'; }
  function setTitle(t) { if (titleEl) titleEl.textContent = t || ''; }
  // What the bar says of what is behind it: the agent's content not yet
  // seen, and the user's own not yet sent (a viewer's word for each).
  function describeBar() {
    const said = [shell.classList.contains('vb-unseen') ? 'Unseen updates' : '', shell.classList.contains('vb-unsent') ? 'Unsent changes' : '']
      .filter(Boolean).join(', ');
    if (said) bar.setAttribute('aria-description', said);
    else bar.removeAttribute('aria-description');
  }
  function setUnseen(on) {
    if (!shell) return;
    shell.classList.toggle('vb-unseen', !!on);
    describeBar();
  }
  // The viewer holds something of the user's that is not sent: rolled up,
  // the handle flashes slowly until it is (the stylesheet says how).
  function setUnsent(on) {
    if (!shell) return;
    shell.classList.toggle('vb-unsent', !!on);
    describeBar();
  }

  // Fire-and-forget refresh pulse for simple viewers (e.g. the review webview after
  // an auto-reload). md instead drives .vb-refreshed itself, holding the pulse until
  // its new content lands — same CSS either way.
  function flash() {
    if (!shell) return;
    shell.classList.remove('vb-refreshed');
    void shell.offsetWidth; // restart the animation even if it's mid-pulse
    shell.classList.add('vb-refreshed');
  }

  if (escToHide) {
    document.addEventListener('keydown', (event) => {
      // Esc rolls up (reversible) when shown; collapsed/closed it's left for the CLI.
      // An open modal (viewer selector, path chooser, session picker) owns Esc —
      // this capture listener fires before the modal's own handlers ever could.
      if (event.key === 'Escape' && state === 'open') {
        if (document.querySelector('.at-modal-overlay')) return;
        if (typeof keepsEsc === 'function' && keepsEsc(event)) return;
        event.preventDefault();
        event.stopPropagation();
        hide();
      }
    }, true);
  }

  // Keep the band/handle bottom snapped to the terminal grid as the window resizes.
  window.addEventListener('resize', () => {
    if (!shell) return;
    if (state === 'open') applyOpenSize();
    else if (state === 'hidden') shell.style.setProperty('--vb-collapsed-h', collapsedHeight() + 'px');
    else return;
    // After the re-snap, not on the raw resize: the host's own resize listener
    // runs first and would read the pre-snap edge.
    emitGeometryChange();
  });

  const api = {
    mount, open, hide, withdraw, show, toggle, toggleFullSize, pagesFull, pagesSplit, stepped, close, isOpen, isHidden, isFull,
    setTitle, makeBtn, makeCopyBtn, flash, setUnseen, setUnsent,
    userSent, recede, contentArrived, agentWrote, setWriting,
    get shell() { return shell; },
    get bar() { return bar; },
    get barLeft() { return barLeft; },
    get barRight() { return barRight; },
    get content() { return content; },
    get titleEl() { return titleEl; },
  };
  return api;
}

module.exports = { createViewerBand, userIsTyping, setTypingProbe, setUserAway, userIsAway };
