// One Chrome window at a time has the panel, so that there is one place for the
// links of every session. A panel that opens asks for the one in another window:
// that one says what it shows and which session each tab was with, and closes
// once its terminal is here, or after a moment, if this one shows another.
//
// An extension sees its own Chrome profile only: each can have a panel.

const LEAVE_MS = 2000; // for the terminal to be here first, or it would go to its AgentTerm window in between
const ANSWER_MS = 500; // one that hangs is not waited for

// state(): what the panel has, for the next one. Gives take(window), which asks
// for that, null without another panel, and left(), called when the terminal is
// in another panel: whether this one closes for it.
export function createOnePanel({ state }) {
  const openedAt = Date.now();
  let mine = null;
  let leaving = false;

  chrome.runtime.onMessage.addListener((message, sender, answer) => {
    if (message.type !== 'panel-opened' || mine === null || message.window === mine || message.at < openedAt) return;
    answer(state());
    leaving = true;
    setTimeout(() => window.close(), LEAVE_MS);
  });

  return {
    async take() {
      ({ id: mine } = await chrome.windows.getCurrent());
      return Promise.race([
        chrome.runtime.sendMessage({ type: 'panel-opened', window: mine, at: openedAt }).then((had) => had || null, () => null),
        new Promise((resolve) => setTimeout(resolve, ANSWER_MS, null)),
      ]);
    },
    left() {
      if (leaving) window.close();
      return leaving;
    },
  };
}
