// The session the tab in front is with, out of the windows' answers (pages.js), or
// null for none.
//
// A page can be the own of several sessions, and the one it was made so last has
// it. A page that is no session's own goes with its tab: `tab` is the session the
// tab was with ({ id, session }), before a link in the page led on. `out` is a session
// the user took the tab from: none of its pages is its own there. A page that a
// conversation only names is no session's yet.
//
// Only a window in sight has tabs, and only while an AI CLI runs in it: at its picker or in
// its shell it is AgentTerm's alone. (starting: the tab waits for one, whose window need not
// say so yet.) One that was hidden, by the user or because it was not used, has none until
// it is opened again: whoseHidden is the one a tab would be with. And whoseLeft is the one
// at whose picker the tab's session is the first to go on with, as where its CLI was left.
function find(windows, { tab = null, out = null } = {}) {
  const own = windows.filter(({ page, session }) => page && page.at && (out === null || session !== out)).sort((a, b) => b.page.at - a.page.at)[0];
  return own || (tab && windows.find((win) => isWith(tab, win))) || null;
}
const whosePage = (windows, { starting = false, ...at } = {}) => find(windows.filter(({ inSight, cli }) => inSight && (cli || starting)), at);
const whoseHidden = (windows, at) => find(windows.filter(({ inSight }) => !inSight), at);
function whoseLeft(windows, tab) {
  if (!tab || windows.some(({ session }) => session !== null && session === tab.session)) return null; // it goes on already
  const can = windows.filter(({ inSight, left }) => inSight && left && left.id === tab.session);
  return can.find(({ id }) => id === tab.id) || can[0] || null;
}

// The windows in sight, by when they were used, if only for a link.
function byUse(windows) {
  const at = ({ usedAt = 0, linkAt = 0 }) => Math.max(usedAt || 0, linkAt || 0);
  return windows.filter(({ inSight }) => inSight).sort((a, b) => at(b) - at(a));
}
// The ones of them a tab can be given to: those with a CLI running. First any that names
// the page, then the one shown last.
function toHave(windows, shown = null) {
  const rank = ({ id, page }) => (page ? 0 : id === shown ? 1 : 2);
  return byUse(windows).filter(({ cli }) => cli).sort((a, b) => rank(a) - rank(b));
}

// The session, in whichever window it is now, or the window if it had none yet.
const isWith = ({ id, session }, win) => (session === null ? win.id === id : win.session === session);

module.exports = { whosePage, whoseHidden, whoseLeft, byUse, toHave, isWith };
