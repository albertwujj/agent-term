// Custom title-bar content rendered into the Electron `titleBarOverlay`
// region on Windows. Replaces:
//   · the OS default narrow title strip (we extend it to 42px)
//   · the in-renderer session banner (was src/session-banner.js)
//   · the application menu line (was buildAppMenu in src/main.js)
//
// What it shows (left to right):
//   · Prompt text — the verbatim user prompt, full 16px Cascadia Mono
//     (same font as the terminal body below). Dim italic fallback when
//     no prompt yet ("waiting for prompt…"; before any CLI, the start line).
//   · Jobs icon — a background job of this session is running (a start
//     record with a live process in the docs/dev/job-events.md spool). The
//     question it answers is "is anything still working for me", asked
//     mostly after a session resume, when the CLI's own task display is
//     gone but the jobs survived. Grey for the expected shape (one job,
//     no number); amber with the count beside it past that — several at
//     once usually means something was left behind. Hover names the jobs;
//     click opens a popover with per-job running durations. Static
//     open-arc glyph; never animates.
//   · Held-reports icon — a job has ended and its report has not reached the
//     agent yet, so the runner going away never reads as "and nothing is
//     coming". Grey while the hold ends by itself (the quiet period, an active
//     agent); amber when only the user can end it (keys typed since the last
//     Enter). Hover says why; click lists the reports and offers to send them
//     now. Static envelope; never animates.
//   · Lock icon — who holds agent-lock's lock/agent on the session's repo:
//     shape = what the lock is doing (open outline free on a work branch,
//     filled held by an active holder, outline held by an idle one, dashed
//     held with no window open), color = whose (green with a check for
//     this window, the holder window's hue otherwise, greys for the rest).
//     Status only, tooltip carries the words; never animates. State comes
//     from main's git poll via src/lock-status.js.
//
// There is deliberately no "agent working" indicator here: the console
// below shows that itself, and the bar should hold nothing that moves on
// its own. The working signal still drives the taskbar, the phone viewer,
// the padlock's filled/hollow holder and the job nudge; it just isn't drawn.
//
// Per-session identity color: rendered as a thin (3px) hue-colored line
// at the BOTTOM of the chrome bar — a delineator between chrome and the
// terminal body. Doesn't compete with the prompt text for attention or
// space. The taskbar icon and picker rows carry the same hue via their
// own geometry (taskbar = chip-letter underline, picker = left stripe);
// the COLOR is the shared identity, not the mechanism.
//
// Interaction:
//   · The bar drags the window everywhere but the text and the icons. The
//     text slot is only as wide as its words, and the grip after it never
//     narrows below a caption button's width, so a long prompt still
//     leaves somewhere to grab once the window is no longer maximized.
//   · Right-click on the prompt area copies the full captured prompt.
//   · Before a CLI, the start line is a click target: the picker again
//     in this window (onSessionsClick; main decides whether it still may).

const { raise } = require('./top-layer');
const { GOING, SAID, WAYS } = require('./panel/cover');

const BAR_HEIGHT_PX = 42;
// The text slot before any CLI. The picker is up or was dismissed and the
// launcher band sits right under the bar, so the line points there.
const START_LINE = 'Click below to start an AI CLI with any recommended options';
const BODY_FONT = '16px "Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "Courier New", monospace';
// 1px hue divider — Windows-native chrome weight. Lives as a separate
// full-width fixed element BELOW the chrome bar (not as the bar's own
// border) so it extends edge-to-edge across the whole window, past
// where env(titlebar-area-width) ends and the system caption buttons
// begin. On the chrome bar itself we use a no-border layout.
const HUE_LINE_PX = 1;
// Breathing room between the hue divider and the terminal's first row.
// Without it the xterm grid hugs the 1px line and the divider reads as
// part of the terminal output rather than a chrome separator. Exposed as
// the --at-chrome-bottom-gap CSS variable; index.html adds it to the
// terminal's margin-top + subtracts from its height so xterm gets a
// shorter row count instead of being clipped at the bottom.
const CHROME_BOTTOM_GAP_PX = 6;

// Stylesheet for the bar. Exported so the preview script can inject the
// same CSS into a standalone page and render the bar at multiple states.
const BAR_CSS = `
.at-chrome {
  position: fixed;
  top: env(titlebar-area-y, 0);
  left: env(titlebar-area-x, 0);
  width: env(titlebar-area-width, 100%);
  height: env(titlebar-area-height, ${BAR_HEIGHT_PX}px);
  z-index: 9000;
  display: flex; align-items: center;
  background: #0c0c0c;
  font: ${BODY_FONT};
  color: #cccccc;
  user-select: none;
  -webkit-app-region: drag;
  padding: 0 14px;
  box-sizing: border-box;
}
.at-chrome-hue-divider {
  /* Hue divider, drawn as a separate fixed element so it spans the
     entire window width — past env(titlebar-area-width) where the
     caption buttons end. Sits at the bottom of the chrome bar / top of
     the terminal body. */
  position: fixed;
  top: env(titlebar-area-height, ${BAR_HEIGHT_PX}px);
  left: 0;
  right: 0;
  height: ${HUE_LINE_PX}px;
  z-index: 9000;
  background: var(--at-hue, #1c1c1c);
  pointer-events: none;
}
.at-chrome-text {
  flex: 0 1 auto;
  align-self: stretch;
  display: flex;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #e6e6e6;
  -webkit-app-region: no-drag;
}
/* The rest of the bar after the text: the window's drag handle. */
.at-chrome-grip {
  flex: 1 0 48px;
  align-self: stretch;
  -webkit-app-region: drag;
}
.at-chrome-text.dim {
  color: #909090;
  font-style: italic;
}
.at-chrome-text.at-chrome-sessions { cursor: pointer; }
.at-chrome-text.at-chrome-sessions:hover { color: #c8c8c8; }
.at-chrome-lock, .at-chrome-jobs, .at-chrome-held {
  flex: 0 0 auto;
  width: 16px; height: 16px;
  margin: 0 6px 0 10px;
  display: inline-block;
  -webkit-app-region: no-drag;
}
.at-chrome-lock svg, .at-chrome-jobs svg, .at-chrome-held svg { width: 16px; height: 16px; display: block; }
.at-chrome-jobs, .at-chrome-held {
  width: auto;
  display: inline-flex; align-items: center; gap: 3px;
  cursor: default;
}
.at-chrome-held { cursor: pointer; }
/* In a narrow window the session's own text gives way first, then what is said
   here, and the buttons stay whole. By so much first that what is left for the
   rest is no part of a pixel, which would cut a word off. */
.at-chrome:has(.at-chrome-away) .at-chrome-text { flex-shrink: 1000000; }
.at-chrome-away {
  flex: 0 1 auto; min-width: 0;
  display: inline-flex; align-items: center; gap: 8px;
  margin: 0 6px 0 10px;
  font: 13px system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #9aa0a6;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}
.at-chrome-away > span { min-width: 0; margin-right: 2px; overflow: hidden; text-overflow: ellipsis; }
.at-chrome-away button {
  flex: none;
  font: inherit;
  color: #e8eaed;
  background: #26282c;
  border: 1px solid #3c4043;
  border-radius: 5px;
  padding: 3px 11px;
  cursor: pointer;
}
.at-chrome-away button:hover { background: #303338; }
.at-chrome-jobs-count { font-size: 13px; line-height: 16px; }
.at-chrome-jobs-pop {
  position: fixed;
  top: calc(env(titlebar-area-height, ${BAR_HEIGHT_PX}px) + 6px);
  right: 12px;
  z-index: 9100;
  background: #161616;
  border: 1px solid #333333;
  border-radius: 4px;
  padding: 8px 12px;
  font: 13px "Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "Courier New", monospace;
  color: #cccccc;
  max-width: min(60vw, 640px);
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
  -webkit-app-region: no-drag;
}
.at-chrome-jobs-pop .at-chrome-jobs-row {
  display: flex; gap: 16px; align-items: baseline;
  white-space: nowrap;
  line-height: 1.7;
}
.at-chrome-jobs-pop .cmd { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; }
.at-chrome-jobs-pop .dur { flex: 0 0 auto; color: #909090; }
.at-chrome-jobs-pop .at-chrome-held-foot {
  display: flex; gap: 16px; align-items: center; justify-content: space-between;
  margin-top: 6px; padding-top: 6px;
  border-top: 1px solid #2a2a2a;
  color: #909090;
}
.at-chrome-held-send {
  flex: 0 0 auto;
  font: inherit;
  color: #e6e6e6;
  background: #2a2a2a;
  border: 1px solid #444444;
  border-radius: 3px;
  padding: 2px 10px;
  cursor: pointer;
  white-space: nowrap;
}
.at-chrome-held-send:hover { background: #363636; }
`;

// Padlock glyphs, 16x16; `currentColor` is set per state on the wrapper.
const LOCK_SHACKLE = '<path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>';
const LOCK_SHACKLE_OPEN = '<path d="M11 7V5a3 3 0 0 0-6 0v0.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
const LOCK_BODY_FILL = '<rect x="3" y="7" width="10" height="7" rx="1.6" fill="currentColor"/>';
const LOCK_BODY_OUTLINE = '<rect x="3.5" y="7.5" width="9" height="6" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.4"/>';
const LOCK_CHECK = '<path d="M5.6 10.4l1.7 1.7 3.3-3.5" fill="none" stroke="#0c0c0c" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>';
const DASHED = ' stroke-dasharray="1.8 1.3"/>';
const LOCK_GLYPHS = {
  free: LOCK_SHACKLE_OPEN + LOCK_BODY_OUTLINE,
  mine: LOCK_SHACKLE + LOCK_BODY_FILL + LOCK_CHECK,
  'other-active': LOCK_SHACKLE + LOCK_BODY_FILL,
  'other-idle': LOCK_SHACKLE + LOCK_BODY_OUTLINE,
  'no-window': (LOCK_SHACKLE + LOCK_BODY_OUTLINE).split('/>').join(DASHED),
};
const LOCK_COLORS = { free: '#909090', mine: '#a3d977', 'no-window': '#7a7a7a' };

// Jobs glyph: an open three-quarter arc — work in progress, drawn still.
// (The bar never animates; the console below is where motion lives.)
const JOBS_GLYPH = '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-dasharray="26 8.6" transform="rotate(-90 8 8)"/>';
// One running job is a session's expected shape; several at once usually
// means something was left behind — same amber the console uses for warn
// badges.
const JOBS_WARN_COLOR = '#dcdcaa';

// Markup for the background-jobs indicator, or '' when nothing is running.
// jobs: { count, jobs: [{ cmd, startedMs }] } from main's job-watch poll.
// One job is the arc alone; past that the count sits beside it. Hover
// names the jobs, click opens the popover with running durations.
function renderJobsMarkup(jobs) {
  if (!jobs || !jobs.count) return '';
  const many = jobs.count > 1;
  const color = many ? JOBS_WARN_COLOR : '#909090';
  const tooltip = (many ? `${jobs.count} background jobs running:` : 'background job running:')
    + '\n' + (jobs.jobs || []).map((j) => j.cmd).join('\n');
  return `<span class="at-chrome-jobs" style="color:${color}" title="${escapeHtml(tooltip)}">`
    + `<svg viewBox="0 0 16 16" aria-hidden="true">${JOBS_GLYPH}</svg>`
    + (many ? `<span class="at-chrome-jobs-count">${jobs.count}</span>` : '')
    + '</span>';
}

// Report envelope: a message on its way to the agent, drawn still.
const HELD_GLYPH = '<rect x="2.25" y="3.75" width="11.5" height="8.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.5"/>'
  + '<path d="M3 5l5 3.8L13 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>';

function fmtQuiet(ms) {
  const s = Math.round((ms || 0) / 1000);
  return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
}

// Why the report is waiting, and what ends that.
function heldReasonText(held) {
  if (held.reason === 'composing') return 'keys were typed here since the last Enter, and it waits for the next one';
  const quiet = `${fmtQuiet(held.quietMs)} of quiet`;
  return held.reason === 'active' ? `the agent is active, and it goes out after ${quiet}` : `it goes out after ${quiet}`;
}

// Markup for the held-reports indicator, or '' when nothing is waiting.
// held: { count, reason, quietMs, items: [{ text, finishedAt, gone }] } from
// main's job-watch poll. Amber is the hold only the user can end.
function renderHeldMarkup(held) {
  if (!held || !held.count) return '';
  const color = held.reason === 'composing' ? JOBS_WARN_COLOR : '#909090';
  const tooltip = `${held.count > 1 ? `${held.count} job reports` : 'job report'} waiting: ${heldReasonText(held)}`
    + '\n' + (held.items || []).map(heldItemText).join('\n');
  return `<span class="at-chrome-held" style="color:${color}" title="${escapeHtml(tooltip)}">`
    + `<svg viewBox="0 0 16 16" aria-hidden="true">${HELD_GLYPH}</svg>`
    + (held.count > 1 ? `<span class="at-chrome-jobs-count">${held.count}</span>` : '')
    + '</span>';
}

function heldItemText(it) {
  return it.text || 'background job';
}

// "running 42m" for the popover rows, computed when it opens.
function fmtRunning(startedMs, now) {
  if (!startedMs) return '';
  return `running ${fmtSpan(now - startedMs)}`;
}

function fmtSpan(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), rm = m % 60;
  return `${h}h${rm ? ` ${rm}m` : ''}`;
}

// Rows of the held-reports popover, then why they wait and the way past it:
// with keys typed, the report joins the prompt and the user's Enter sends both.
// Pure, like the bar's other markup; toggleHeldPopover stamps `now`.
function renderHeldPopoverMarkup(held, now) {
  const rows = (held.items || []).map((it) =>
    `<div class="at-chrome-jobs-row"><span class="cmd">${escapeHtml(heldItemText(it))}</span>`
    + `<span class="dur">${it.gone ? 'gone' : 'finished'} ${escapeHtml(fmtSpan(now - it.finishedAt))} ago</span></div>`);
  return rows.join('')
    + `<div class="at-chrome-held-foot"><span>${escapeHtml(heldReasonText(held))}</span>`
    + `<button type="button" class="at-chrome-held-send">${held.reason === 'composing' ? 'To prompt' : 'Send now'}</button></div>`;
}

// The open popover, running jobs or held reports, and which: only one at a time.
let jobsPopover = null;
let jobsPopoverKind = null;
let sendHeldReports = null;

function closeJobsPopover() {
  if (!jobsPopover) return;
  try { jobsPopover.remove(); } catch {}
  document.removeEventListener('mousedown', onJobsPopoverOutside, true);
  jobsPopover = null;
  jobsPopoverKind = null;
}

// Dismiss on a press OUTSIDE the popover — not on click, and not on
// presses inside it, so a copy gesture (press, drag across a row,
// release) completes with the popover still up. A press on the icon
// itself is left to the click toggle, which would otherwise reopen what
// this just closed.
function onJobsPopoverOutside(ev) {
  const t = ev.target;
  if (t && t.closest && (t.closest('.at-chrome-jobs-pop') || t.closest('.at-chrome-jobs')
    || t.closest('.at-chrome-held'))) return;
  closeJobsPopover();
}

function showJobsPopover(kind, html) {
  const pop = document.createElement('div');
  pop.className = 'at-chrome-jobs-pop';
  pop.innerHTML = html;
  document.body.appendChild(pop);
  raise(pop); // over a view that fills the window under the bar
  jobsPopover = pop;
  jobsPopoverKind = kind;
  // The opening gesture's mousedown already happened (we open on click),
  // so the outside-press listener can attach immediately.
  document.addEventListener('mousedown', onJobsPopoverOutside, true);
  return pop;
}

// Click detail on the held-reports icon. Pressing the button keeps focus where
// it was (the bar's mousedown handler does the same for the icon), so typing
// carries on in whatever had it.
function toggleHeldPopover() {
  const wasOpen = jobsPopoverKind === 'held';
  closeJobsPopover();
  if (wasOpen) return;
  const held = lastState && lastState.heldReports;
  if (!held || !held.count) return;
  const pop = showJobsPopover('held', renderHeldPopoverMarkup(held, Date.now()));
  const button = pop.querySelector('.at-chrome-held-send');
  button.addEventListener('mousedown', (ev) => ev.preventDefault());
  button.addEventListener('click', () => {
    closeJobsPopover();
    if (typeof sendHeldReports === 'function') sendHeldReports();
  });
}

// Click detail: one row per job — command, and how long it has been
// running. Built fresh on open (durations current at that moment), closed
// by a press outside it or the next state push. Rows are selectable text:
// the command line is exactly what a kill or a re-run needs.
function toggleJobsPopover() {
  const wasOpen = jobsPopoverKind === 'jobs';
  closeJobsPopover();
  if (wasOpen) return;
  const jobs = lastState && lastState.jobs;
  if (!jobs || !jobs.count) return;
  const now = Date.now();
  showJobsPopover('jobs', (jobs.jobs || []).map((j) =>
    `<div class="at-chrome-jobs-row"><span class="cmd">${escapeHtml(j.cmd)}</span>`
    + `<span class="dur">${escapeHtml(fmtRunning(j.startedMs, now))}</span></div>`).join(''));
}

// Markup for the lock icon, or '' when there is nothing to coordinate.
// lock: { state, hue, tooltip } from src/lock-status.js.
function renderLockMarkup(lock) {
  if (!lock || !lock.state || lock.state === 'none' || !LOCK_GLYPHS[lock.state]) return '';
  const color = LOCK_COLORS[lock.state] || hueColor(lock.hue) || '#909090';
  return `<span class="at-chrome-lock ${lock.state}" style="color:${color}" title="${escapeHtml(lock.tooltip || '')}">`
    + `<svg viewBox="0 0 16 16" aria-hidden="true">${LOCK_GLYPHS[lock.state]}</svg></span>`;
}

// The terminal is in the Chrome panel, and a view covers the place in the window
// that says so (src/panel/cover.js).
function renderAwayMarkup(away, going) {
  if (!away) return '';
  const buttons = WAYS.map(([way, label]) => `<button type="button" data-way="${way}">${label}</button>`).join('');
  return `<span class="at-chrome-away"><span>${going ? GOING : SAID}</span>${buttons}</span>`;
}

let mountedRoot = null;
let isAway = false;
let isGoing = false;
let stylesInjected = false;
let lastState = null;

function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement('style');
  style.textContent = BAR_CSS;
  document.head.appendChild(style);
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function ensureMounted({ onContextMenu, onSessionsClick, onSendHeldReports, ways } = {}) {
  if (mountedRoot) return mountedRoot;
  sendHeldReports = onSendHeldReports;
  injectStyles();
  const el = document.createElement('div');
  el.className = 'at-chrome';
  el.innerHTML = renderBarMarkup({});
  document.body.appendChild(el);
  el.style.webkitAppRegion = 'drag';
  el.addEventListener('mousedown', (ev) => {
    // A press on the held-reports icon or on one of WAYS leaves focus where it was.
    if (ev.target && ev.target.closest && ev.target.closest('.at-chrome-held, .at-chrome-away')) ev.preventDefault();
    if (ev.button !== 2) return;
    ev.preventDefault();
    ev.stopPropagation();
  });
  el.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof onContextMenu === 'function') onContextMenu();
  });
  // Jobs and held-reports icon click → detail popover; start line → the picker
  // again. Delegated so they survive the innerHTML replacement update() does.
  el.addEventListener('click', (ev) => {
    const closest = (sel) => ev.target && ev.target.closest && ev.target.closest(sel);
    if (closest('.at-chrome-jobs')) {
      ev.stopPropagation();
      toggleJobsPopover();
      return;
    }
    if (closest('.at-chrome-held')) {
      ev.stopPropagation();
      toggleHeldPopover();
      return;
    }
    if (closest('.at-chrome-away button') && ways) {
      ev.stopPropagation();
      ways[closest('.at-chrome-away button').dataset.way]();
      return;
    }
    if (closest('.at-chrome-sessions') && typeof onSessionsClick === 'function') {
      ev.stopPropagation();
      onSessionsClick();
    }
  });
  // Full-width hue divider, sibling of the chrome bar — sits at the
  // exact bottom of the titleBarOverlay region and extends past
  // env(titlebar-area-width) so it covers the area beneath the system
  // caption buttons too.
  const divider = document.createElement('div');
  divider.className = 'at-chrome-hue-divider';
  document.body.appendChild(divider);
  mountedRoot = el;
  document.body.style.setProperty('--at-chrome-height', BAR_HEIGHT_PX + 'px');
  document.body.style.setProperty('--at-chrome-bottom-gap', CHROME_BOTTOM_GAP_PX + 'px');
  return el;
}

// Pure helper used by the preview script — given a state, return the
// inner HTML markup for the bar. Production's update() does the same
// composition by mutating the DOM in place.
function renderBarMarkup(state) {
  const s = state || {};
  let text, dim, sessions = false;
  if (s.prompt) {
    text = s.prompt;
    dim = false;
  } else if (s.cli) {
    text = 'waiting for prompt…';
    dim = true;
  } else {
    text = START_LINE;
    dim = true;
    sessions = true;
  }
  return `
    <span class="at-chrome-text${dim ? ' dim' : ''}${sessions ? ' at-chrome-sessions' : ''}">${escapeHtml(text)}</span>
    <span class="at-chrome-grip"></span>
    ${renderAwayMarkup(s.away, s.going)}
    ${renderJobsMarkup(s.jobs)}
    ${renderHeldMarkup(s.heldReports)}
    ${renderLockMarkup(s.lock)}
  `;
}

// Return the CSS color string for a session hue, or null when there
// isn't one yet (pre-CLI / picker state).
function hueColor(hue) {
  if (typeof hue !== 'number') return null;
  return `oklch(65% 0.27 ${hue})`;
}

// Update the bar state. payload: { hue, cli, prompt, isWorking, lock, jobs,
// heldReports }; isWorking is carried for other consumers and not drawn here.
function update(payload) {
  const heldBefore = JSON.stringify((lastState && lastState.heldReports) || null);
  lastState = payload || {};
  if (!mountedRoot) return;
  // State moved on; open detail rows would be stale. The held-reports popover
  // holds a button and an active agent pushes state every few seconds, so it
  // goes only when its own rows change, not out from under the pointer.
  if (jobsPopoverKind !== 'held' || heldBefore !== JSON.stringify(lastState.heldReports || null)) {
    closeJobsPopover();
  }

  // Hue accent: drive the full-width divider color via a CSS variable on
  // the document root. Setting it on :root means both the chrome bar AND
  // the divider sibling element (which doesn't share a DOM parent with
  // the chrome bar element) pick up the same value through inheritance.
  // No hue → variable removed, divider falls back to neutral #1c1c1c.
  const color = hueColor(lastState.hue);
  if (color) {
    document.documentElement.style.setProperty('--at-hue', color);
  } else {
    document.documentElement.style.removeProperty('--at-hue');
  }

  draw();
}

function draw() {
  if (mountedRoot) mountedRoot.innerHTML = renderBarMarkup({ ...lastState, away: isAway, going: isGoing });
}

function setAway(on) {
  if (isAway === !!on) return;
  isAway = !!on;
  draw();
}

// It is about to go to its tab by itself (src/panel/switched.js).
function setGoing(on) {
  if (isGoing === !!on) return;
  isGoing = !!on;
  if (isAway) draw();
}

function mount(opts) {
  ensureMounted(opts);
  if (lastState) update(lastState);
}

module.exports = {
  BAR_HEIGHT_PX,
  START_LINE,
  BAR_CSS,
  renderBarMarkup,
  renderLockMarkup,
  renderJobsMarkup,
  renderHeldMarkup,
  renderHeldPopoverMarkup,
  hueColor,
  mount,
  update,
  setAway,
  setGoing,
};
