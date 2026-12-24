// A review that cannot render because markdown-it-py is missing for the
// Python AgentTerm renders it with (main.js, render-review-package) has no
// page to open, so the offer stands in a notice strip under the chrome bar
// (notice-strip.js), as agent-threads' missing clone stands in the card that
// sent (markdown-viewer.js, askRunbookDecision). Its button asks the current
// agent to install it: main pastes the prompt and submits it, as it does the
// clone's, and the button carries that prompt as its tooltip. The strip then
// waits, asking main once a second, and opens the review once the import
// works. The ✕ cancels, before the ask or during the wait.
//
// Asking is asking for something that plays out in the terminal, so a
// full-size band recedes then to show it. The wait starts at the ask, like
// the clone's: a strip left up unanswered asks nothing of the shell. An
// install that lands while the user types holds the open until they stop,
// as a handoff does (renderer.js, openHandoff).
const { showNotice } = require('./notice-strip');
const { REVIEW_PYTHON_PACKAGE } = require('./review-python-dep');

const REVIEW_DEP_SETUP_URL = 'https://github.com/albertwujj/agent-term/blob/main/docs/setup.md#install-the-terminal';
const REVIEW_DEP_ASK_LABEL = 'Ask the agent to install it';
const REVIEW_DEP_POLL_MS = 1000;

// requestInstall: () => { ok, installed?, error? }, main's paste of the prompt
//   (installed: the import already works, so there is nothing to ask).
// depState: () => { installed }, main's probe of the interpreter.
// onInstalled: opens the review. Returns { el, remove }; remove takes the
// strip down and ends its wait, as the ✕ does.
function offerReviewDepInstall({
  python,
  prompt,
  top = '0px',
  requestInstall,
  depState,
  onInstalled,
  canOpen = () => true,
  recede = () => {},
  openLink = () => {},
  onError = () => {},
  pollMs = REVIEW_DEP_POLL_MS,
}) {
  let polling = null;
  let probing = false;
  let done = false;
  const stop = () => {
    done = true;
    if (polling) clearInterval(polling);
    polling = null;
  };
  const el = showNotice(`Reviews need ${REVIEW_PYTHON_PACKAGE}, which is not installed for ${python}.`, {
    top,
    link: { label: 'setup', onClick: () => openLink(REVIEW_DEP_SETUP_URL) },
    action: { label: REVIEW_DEP_ASK_LABEL, title: prompt, onClick: (button) => ask(button) },
    onClose: stop,
  });
  const remove = () => {
    stop();
    el.remove();
  };
  const installed = () => {
    if (done) return;
    remove();
    onInstalled();
  };
  // One probe at a time: a login shell can take longer than the interval.
  const tick = async () => {
    if (done || probing) return;
    probing = true;
    try {
      const state = await depState();
      if (state && state.installed && canOpen()) installed();
    } catch {
      // The next tick asks again.
    } finally {
      probing = false;
    }
  };
  async function ask(button) {
    if (done || button.disabled) return;
    button.disabled = true;
    let result = null;
    try { result = await requestInstall(); } catch {}
    if (done) return;
    if (result && result.installed) { installed(); return; }
    if (!result || !result.ok) {
      button.disabled = false;
      onError((result && result.error) || 'No active terminal process');
      return;
    }
    button.remove();
    el.querySelector('.at-notice-text').textContent =
      `Waiting for the agent to install ${REVIEW_PYTHON_PACKAGE}. The review opens once it is installed.`;
    recede();
    polling = setInterval(tick, pollMs);
  }
  return { el, remove, waiting: () => !!polling };
}

module.exports = {
  offerReviewDepInstall,
  REVIEW_DEP_SETUP_URL,
  REVIEW_DEP_ASK_LABEL,
  REVIEW_DEP_POLL_MS,
};
