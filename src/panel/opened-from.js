// Whether a new tab was opened from the page in front, whose session it then goes
// with. A link in another app, such as a chat, opens one that Chrome says the same of:
// the tab in front is its opener. But Chrome comes to the front with it, within
// moments before or after, which a link on a page in front does not do. A page
// opening a tab itself gives no address yet (pendingUrl), and a link opened behind
// the page is not active, so neither can be from elsewhere.
const WITH_MS = 300;

// notFrom(id): the tab was taken for one of the page in front, and is not.
function createOpenedFrom({ notFrom, now = Date.now }) {
  let focusedAt = -Infinity; // when this Chrome window last came to the front
  let last = null; // the last tab that may turn out to have come with it
  return {
    created({ id, active, pendingUrl }) {
      if (!active || !pendingUrl) return true;
      if (now() - focusedAt < WITH_MS) return false;
      last = { id, at: now() };
      return true;
    },
    focused() {
      focusedAt = now();
      if (last && focusedAt - last.at < WITH_MS) notFrom(last.id);
      last = null;
    },
  };
}

module.exports = { createOpenedFrom };
