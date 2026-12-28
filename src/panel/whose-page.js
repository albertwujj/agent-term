// The session to show beside the page in front, out of the windows' answers
// (pages.js), the last used first. { win, take }: take is whether to show it at
// once, or else to offer it. null: the one shown stays.
//
// A page can be the own of several sessions, and the one it was made so last has
// it. A page that is no session's own goes with its tab: `tab` is the session the
// tab was with ({ id, session }), before a link in the page led on. A session
// given back to AgentTerm is only offered: the user has it there.
function whosePage(windows, { current = null, away = new Set(), tab = null } = {}) {
  const own = windows.filter(({ page }) => page && page.at).sort((a, b) => b.page.at - a.page.at)[0];
  if (own) return own.id === current ? null : { win: own, take: !away.has(own.id) };
  const its = tab && windows.find((win) => isWith(tab, win));
  if (its && its.id !== current) return { win: its, take: !away.has(its.id) };
  const naming = windows.filter(({ page }) => page);
  if (!naming.length || naming.some(({ id }) => id === current)) return null;
  return { win: naming[0], take: false };
}

// The session, in whichever window it is now, or the window if it had none yet.
const isWith = ({ id, session }, win) => (session === null ? win.id === id : win.session === session);

module.exports = { whosePage, isWith };
