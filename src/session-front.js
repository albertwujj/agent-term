// What stands in front of the terminal between sessions: the picker, the strip
// that starts a CLI, the band of a resume or a typed launch line, and the
// notices of a session's change of window or code.
//
// It is wherever the terminal is, in the window (renderer.js) or in the Chrome
// panel (chrome-panel/panel.js): main sends what happens to the one that has the
// terminal (`heard`), and either answers through its window.pty. When the terminal
// moves, give() takes it all down and says what there was, and accept() puts that up
// on the other side.
//
// The picker and the strip are drawn in the window alone. The panel has a short list in
// their place (panel.js), and only keeps that they are up, for the window to have them
// again.
//
// Host: createPicker, for a host that draws them. top, the CSS of where a notice goes. toast(text, options), pill(text, ms)
// and pillOff(). fit(): a band took or gave back rows (band-rows.js). focus(). opening():
// the picker is about to open. closed({ launched }): it has closed, and with
// `launched` what was picked plays out in the terminal. changed(), for a host
// that wants it: what state() says may be other now.

const { parseLaunch, leftOutNote } = require('./cli-detect');
const { resumeLaunch } = require('./cli-conversation');
const launcherBand = require('./launcher-band');
const resumeHint = require('./resume-hint');
const bandRows = require('./band-rows');
const { showNotice } = require('./notice-strip');

// Why a session resumes here through its CLI. Where the user expected its window
// back, as AgentTerm closed it while it was hidden, that is said: under
// the resume band, which shows as for a picked row (again, when the row pick already
// showed it), or alone for a session that resumes by id and has no band. One
// started with options says that they are left out, but for a restart the user asked
// for, whose notice said so before the press.
const RESUME_REASONS = {
  picked: '',
  'closed-cap': 'AgentTerm closed this session while it was hidden, to keep at most 8 running',
  'closed-unused': 'AgentTerm closed this session after it was hidden and unused for a long time',
  restarted: '',
};
const LAUNCH_PILL_MS = 20000;

// The picker and the strip where they are not drawn: whether they are up.
const undrawnPicker = ({ text = '' }) => ({ text: () => text, destroy() {}, handleHiddenSearchProgress() {} });
function undrawnStrip() {
  let up = false;
  return { show() { up = true; }, destroy() { up = false; }, isMounted: () => up };
}

function createSessionFront({ createPicker = null, top, toast, pill, pillOff, fit, focus, opening = () => {}, closed = () => {}, changed = null }) {
  const strip = createPicker ? launcherBand : undrawnStrip();
  let picker = null;
  let sessions = []; // of the picker opened last; they order the strip
  let clis = null; // on the strip, while it is up
  let code = null; // { el, news }: the notice that the code changed
  const tell = () => { if (changed) changed(); };
  bandRows.onChange(fit);
  // A button of theirs leaves the keyboard with the terminal.
  document.addEventListener('mousedown', (event) => {
    if (event.target.closest('.at-launcher button, .at-resume-hint button, .at-notice button')) event.preventDefault();
  });
  // Each of them is an element of the body's, and most have a ✕ of their own.
  if (changed) new MutationObserver(tell).observe(document.body, { childList: true });

  // launched: a session was picked or started, which plays out in the terminal.
  function closePicker({ launched = false } = {}) {
    if (!picker) return;
    try { picker.destroy(); } catch {}
    picker = null;
    closed({ launched });
    tell();
  }

  // The picker's chooser kept in view once the picker hands the window to the
  // shell (Esc, a click outside, or a shell command from its Run row). It
  // mounts together with the picker, beneath it, so the terminal reserves its
  // height from the start and nothing shifts when the picker goes; a pick that
  // starts a CLI removes it. A chip starts that CLI the picker's way (its
  // options included); Shift types the line for editing first.
  function showStrip(list) {
    if (strip.isMounted()) return;
    clis = list;
    strip.show({
      clis,
      platform: window.pty.platform,
      onStart: (cli, options) => {
        if (!options.typeOnly) strip.destroy(); // else the launch band takes its place
        window.pty.pickerStartNew(cli, options);
        focus();
      },
    });
  }

  function openPicker(payload, text) {
    const { activeIds = [], cwd = null } = payload || {};
    closePicker();
    opening();
    sessions = (payload && payload.sessions) || [];
    showStrip(launcherBand.launcherClis(sessions));
    picker = (createPicker || undrawnPicker)({
      sessions,
      activeIds,
      cwd,
      text,
      onText: tell,
      startHiddenPromptSearch: (search) => window.pty.startHiddenPromptSearch(search),
      cancelHiddenPromptSearch: (requestId) => window.pty.cancelHiddenPromptSearch(requestId),
      onPick: pick,
      onStartNew: (command, options) => {
        // A launch takes the strip with it, or has its own band take the
        // strip's place; a shell command leaves it up.
        if (parseLaunch(command) && !options.typeOnly) strip.destroy();
        window.pty.pickerStartNew(command, options);
        closePicker({ launched: true });
      },
      onClose: toShell,
    });
    tell();
  }
  function pick(id) {
    // Surface the resume hint immediately. `title` is the identity
    // title (the CLI's name for this conversation, first after the
    // first prompt), so it always agrees with the prompt shown in the
    // chrome line; the CLI's own resume dialog lists it. A session
    // that resumes by id has no dialog, and no hint.
    const picked = sessions.find((session) => session.id === id);
    strip.destroy();
    window.pty.pickerPick(id);
    if (picked && !resumeLaunch(picked)) {
      resumeHint.show({ cli: picked.cli, prompt: picked.prompt, title: picked.title });
    }
    closePicker({ launched: true });
  }
  function toShell() {
    if (!picker) return;
    window.pty.pickerClose();
    closePicker();
  }

  // news: { uncommitted, options, restarting }, the last once it is pressed: a new
  // window opens and resumes the session, and this one closes when that is up, so the
  // button waits. What ends with this window is said here, and nothing asks again.
  function showNewCode(news) {
    const inSight = !!code;
    dropNewCode();
    const el = showNotice("AgentTerm's code changed. Restarting resumes this session in a new window"
      + (news.uncommitted ? ', and also loads changes that are not committed yet.' : '.') + leftOutNote(news.options)
      + ' Work under way stops, and a prompt or comments not sent are lost.', {
      top,
      onClose: () => { code = null; tell(); },
      action: {
        label: news.restarting ? 'Restarting…' : 'Restart on the new code',
        onClick: () => {
          restartingIs(true);
          tell();
          window.pty.restartOnCurrentCode();
        },
      },
    });
    el.querySelector('.at-notice-action').disabled = !!news.restarting;
    if (inSight) el.style.animation = 'none'; // it only says something else now
    code = { el, news };
  }
  const restartingIs = (restarting) => { if (code) showNewCode({ ...code.news, restarting }); };
  function dropNewCode() {
    if (code) code.el.remove();
    code = null;
  }

  const events = {
    'show-picker': (payload) => openPicker(payload),
    'hidden-search-progress': (payload) => { if (picker) picker.handleHiddenSearchProgress(payload); },
    'resume-hint-submit': () => resumeHint.recordSubmit(),
    'resume-hint-intercept-off': () => resumeHint.recordInterceptOff(),
    // A picker launch typed into the shell: the band asks for the Enter that
    // runs it, and goes when main says the line ran, was cleared, or replaced.
    'launch-hint-show': (payload) => {
      resumeHint.showLaunch(payload || {});
      strip.destroy();
    },
    'launch-hint-off': () => resumeHint.recordLaunchOff(),
    'resume-with-reason': (picked) => {
      strip.destroy();
      closePicker();
      if (!picked || !(picked.reason in RESUME_REASONS)) return;
      const why = RESUME_REASONS[picked.reason];
      const leftOut = picked.reason === 'restarted' ? '' : leftOutNote(picked.options);
      if (resumeLaunch(picked)) {
        const said = why ? `${why}, so it resumed through the CLI.` : leftOut && 'This session was resumed.';
        if (said) showNotice(said + leftOut, { top });
        return;
      }
      resumeHint.show({
        cli: picked.cli, prompt: picked.prompt, title: picked.title,
        note: ((why && `${why}, so it needs to resume through the CLI.`) + leftOut).trim(),
      });
    },
    // Main resumes the pick by id: its launch line is being typed, and no band
    // has anything to add. That takes down the one that covered the wait for the
    // session's old window, and the one a row pick showed for a Codex session
    // whose thread main found by name only at the pick.
    'resume-direct': () => resumeHint.destroy({ cancelIntercept: false }),
    // A session another window holds was picked, or this window was opened to
    // take one over: until that window is back in front, or has closed and the
    // launch line is typed here, this window would look like an idle shell.
    'resume-pending': () => {
      strip.destroy();
      closePicker();
      resumeHint.showResuming();
    },
    // Nothing is coming after all (the other window did not answer).
    'resume-up': () => resumeHint.recordResumeUp(),
    // The CLI exited, and the session with it: what the session put here goes,
    // before main opens the picker for the next one.
    'session-ended': () => {
      resumeHint.destroy({ cancelIntercept: false });
      dropNewCode();
    },
    'new-code': (news) => showNewCode(news),
    'restart-failed': (message) => {
      pillOff();
      restartingIs(false);
      toast(message, { variant: 'warn' });
    },
    // A window opens in this one's place, for a restart or the next session.
    'window-coming': ({ cwd, why }) => {
      const starting = cwd ? `Starting new AgentTerm in ${cwd}…` : 'Starting new AgentTerm…';
      pill(why ? `${why} ${starting}` : starting, LAUNCH_PILL_MS);
    },
    'window-failed': (message) => {
      restartingIs(false);
      pillOff();
      toast(`New AgentTerm failed to start: ${message || 'unknown error'}`, { variant: 'error' });
    },
  };

  function clear() {
    closePicker();
    strip.destroy();
    resumeHint.destroy({ cancelIntercept: false });
    dropNewCode();
    pillOff();
  }

  const state = () => ({
    picker: picker ? { text: picker.text() } : null,
    strip: strip.isMounted() ? clis : null,
    band: resumeHint.state(),
    code: code ? code.news : null,
  });

  return {
    heard(name, payload) {
      if (!Object.hasOwn(events, name)) return;
      events[name](payload);
      tell();
    },
    // A CLI runs here, however it was started: nothing offers one.
    cliRuns() {
      strip.destroy();
      closePicker({ launched: true });
    },
    pickerOpen: () => !!picker,
    // For a host that draws no picker: the way past it to the shell, and the session
    // that was left last, which pick() resumes here.
    toShell,
    leftLast: () => (picker && sessions.find(({ isActive }) => !isActive)) || null,
    pick,
    // Where the notice of new code ends, for what goes below it.
    noticeBottom: () => (code ? code.el.offsetTop + code.el.offsetHeight : 0),
    dismissBand: () => resumeHint.destroy(),
    state,
    give() {
      const was = state();
      clear();
      return was;
    },
    clear,
    // payload: the picker's, as it is now, where the picker was open.
    accept(was, payload) {
      clear();
      if (!was) return;
      if (was.strip) showStrip(was.strip);
      if (was.band) resumeHint.restore(was.band);
      if (was.code) showNewCode(was.code);
      if (was.picker && payload) openPicker(payload, was.picker.text);
    },
  };
}

module.exports = { createSessionFront };
