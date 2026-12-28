// A session's window in AgentTerm closes: its tabs close with it, if the user says so there
// (closeItsTabs in main.js), or by themselves with one that is hidden for being idle. A
// pinned one has its place, and stays. So does this Chrome window, with the panel, on an
// empty tab if need be.
//
// Text in a page that is not sent goes with its tab, so the user is told of it. That needs
// a look into each page (refresh.js): one on a site they have kept AgentTerm out of may
// have some. A comment being written here is kept, as one that waits.

const LOOK_MS = 1000; // a page that hangs is one that cannot be told of

const urlOf = (tab) => tab.pendingUrl || tab.url || '';

// moving(tab): it is not the user who takes it out of its group. leave(tab): the comment
// being written there waits.
export function createTabCloser({ hasUnsent, moving, leave }) {
  async function unsentIn(tab) {
    if (tab.discarded || !/^https?:/.test(urlOf(tab))) return false;
    return Promise.race([
      hasUnsent(tab.id).catch((error) => (/error page/i.test(error.message) ? false : null)),
      new Promise((resolve) => setTimeout(resolve, LOOK_MS, null)),
    ]);
  }
  return {
    // The one in front last comes first. unsent: whether the tab has text not sent, or
    // null for may have.
    look: (tabs) => Promise.all([...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0)).map(async (tab) => ({ id: tab.id, title: tab.title || urlOf(tab), unsent: await unsentIn(tab) }))),
    async close(tabs) {
      if (!tabs.length) return;
      const ids = tabs.map(({ id }) => id);
      const here = await chrome.tabs.query({ currentWindow: true });
      if (here.every(({ id }) => ids.includes(id))) await chrome.tabs.create({ active: true });
      ids.forEach(leave);
      ids.forEach(moving);
      // Chrome asks before it closes the last tab of a group, and not if it is in none.
      await chrome.tabs.ungroup(ids);
      await chrome.tabs.remove(ids);
    },
  };
}
