// The session the tab in front is with, out of the windows' answers (pages.js), or
// null for none.
//
// A page can be the own of several sessions, and the one it was made so last has
// it. A page that is no session's own goes with its tab: `tab` is the session the
// tab was with ({ id, session }), before a link in the page led on. `out` is a session
// the user took the tab from: none of its pages is its own there. A page that a
// conversation only names is no session's yet.
//
// Only a window in sight has tabs. One that was hidden, by the user or because it was not
// used, has none until it is opened again: whoseHidden is the one a tab would be with.
function find(windows, { tab = null, out = null } = {}) {
  const own = windows.filter(({ page, session }) => page && page.at && (out === null || session !== out)).sort((a, b) => b.page.at - a.page.at)[0];
  return own || (tab && windows.find((win) => isWith(tab, win))) || null;
}
const whosePage = (windows, at) => find(windows.filter(({ inSight }) => inSight), at);
const whoseHidden = (windows, at) => find(windows.filter(({ inSight }) => !inSight), at);

// The ones a tab can be given to: those whose windows are in sight. First any that names
// the page, then the one shown last, then by when they were used, if only for a link. The
// windows with no CLI running, at the picker or in the shell, come after them.
function toHave(windows, shown = null) {
  const at = ({ usedAt = 0, linkAt = 0 }) => Math.max(usedAt || 0, linkAt || 0);
  const rank = ({ id, page, shell }) => (shell ? 3 : page ? 0 : id === shown ? 1 : 2);
  return windows.filter(({ inSight }) => inSight).sort((a, b) => rank(a) - rank(b) || at(b) - at(a));
}

// The session, in whichever window it is now, or the window if it had none yet.
const isWith = ({ id, session }, win) => (session === null ? win.id === id : win.session === session);

module.exports = { whosePage, whoseHidden, toHave, isWith };
