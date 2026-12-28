// The session the tab in front is with, out of the windows' answers (pages.js), or
// null for none.
//
// A page can be the own of several sessions, and the one it was made so last has
// it. A page that is no session's own goes with its tab: `tab` is the session the
// tab was with ({ id, session }), before a link in the page led on. `out` is a session
// the user took the tab from: none of its pages is its own there. A page that a
// conversation only names is no session's yet.
function whosePage(windows, { tab = null, out = null } = {}) {
  const own = windows.filter(({ page, session }) => page && page.at && (out === null || session !== out)).sort((a, b) => b.page.at - a.page.at)[0];
  return own || (tab && windows.find((win) => isWith(tab, win))) || null;
}

// The one to go on with where the tab has none: one that names the page, or else the
// one shown last, or used last, if only for a link. A window with no CLI running has
// nothing to go on with.
function toGoOnWith(windows, shown = null) {
  const at = ({ usedAt = 0, linkAt = 0 }) => Math.max(usedAt || 0, linkAt || 0);
  const going = windows.filter(({ shell }) => !shell).sort((a, b) => at(b) - at(a));
  return going.find(({ page }) => page) || going.find(({ id }) => id === shown) || going[0] || null;
}

// The session, in whichever window it is now, or the window if it had none yet.
const isWith = ({ id, session }, win) => (session === null ? win.id === id : win.session === session);

module.exports = { whosePage, toGoOnWith, isWith };
