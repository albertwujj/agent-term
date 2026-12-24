// A page the agent says it changed (page-updates.js): the tab of this window
// that has it is loaded again where it is, without being brought to the front.
//
// Loading a page again loses what is being written in it, so a look into the
// page comes first (typing.js), and one with unsent text is left to the user,
// with a row of the panel to say that it was updated. The browser's own refresh
// is all it takes then. One that was loaded again is said in passing (say): it
// changes under the user's eyes, or behind another tab.
//
// The look takes access to the site. Chrome gives it for every site when the
// extension is added, and lets the user take it away: a row says so.

import { tabFor } from '../panel/page-match';

const BURST_MS = 200; // two links to one page, printed together, are one refresh
const EVERY_SITE = { origins: chrome.runtime.getManifest().host_permissions };
const CLOSED = 'access-closed'; // the user has read that the access is missing

// A pattern takes no port, and one without it covers them all.
const siteOf = (url) => { const { protocol, hostname } = new URL(url); return `${protocol}//${hostname}/*`; };

export function createRefresh({ row, accessRow, say }) {
  const waiting = new Map(); // a tab's id to the timer of its refresh
  const loading = new Map(); // a tab loaded again here, to its title from before: a site may set it late
  let shown = null; // the tab the row is about

  function hide() { shown = null; row.hide(); }
  function show(tab, note, buttons = []) {
    shown = tab.id;
    row.show(`Updated: ${tab.title || tab.url}`, { note, buttons, onClose: () => { shown = null; } });
  }

  // In the press itself: Chrome wants one for its question.
  const allow = (then = () => {}) => ['Allow', () => {
    chrome.permissions.request(EVERY_SITE).then((allowed) => allowed && then()).catch((error) => console.warn('[refresh]', error));
  }];

  async function sayAccess() {
    if (await chrome.permissions.contains(EVERY_SITE)) {
      localStorage.removeItem(CLOSED);
      accessRow.hide();
    } else if (!localStorage.getItem(CLOSED)) {
      accessRow.show('Pages cannot refresh by themselves', {
        note: 'Chrome does not give AgentTerm access to all sites. It checks for text you have not sent before it refreshes one.',
        buttons: [allow()],
        onClose: () => localStorage.setItem(CLOSED, '1'),
      });
    }
  }

  async function hasUnsent(tabId) {
    const target = { tabId, allFrames: true };
    await chrome.scripting.executeScript({ target, files: ['typing.js'] }); // for a page older than the extension
    const answers = await chrome.scripting.executeScript({ target, func: () => globalThis.agentTermTyping() });
    if (answers.some(({ result }) => result === true)) return true;
    return answers.every(({ result }) => result === false) ? false : null; // one that failed does not say
  }

  async function refresh(tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.discarded) return; // loaded when it is next shown
    if (!await chrome.permissions.contains({ origins: [siteOf(tab.url)] })) {
      accessRow.hide(); // this one says it, of the page it is about
      show(tab, 'Chrome does not give AgentTerm access to this site, so it was not refreshed.', [allow(() => refresh(tabId))]);
      return;
    }
    const unsent = await hasUnsent(tabId).catch(() => null);
    if (unsent !== false) {
      show(tab, unsent ? 'Not refreshed: you have text there that is not sent.' : 'Not refreshed: AgentTerm cannot look into this page.');
      return;
    }
    if (shown === tabId) hide();
    loading.set(tabId, tab.title || tab.url);
    await chrome.tabs.reload(tabId);
  }

  chrome.tabs.onUpdated.addListener((id, { status }) => {
    if (id === shown && status === 'loading') hide();
    if (status !== 'complete' || !loading.has(id)) return;
    say(`Page refreshed: ${loading.get(id)}`);
    loading.delete(id);
  });
  chrome.tabs.onRemoved.addListener((id) => { loading.delete(id); if (id === shown) hide(); });
  const accessChanged = () => { sayAccess().catch((error) => console.warn('[refresh]', error)); };
  chrome.permissions.onAdded.addListener(accessChanged);
  chrome.permissions.onRemoved.addListener(accessChanged);
  accessChanged();

  return async function updated(url) {
    const tab = tabFor(url, await chrome.tabs.query({ currentWindow: true }));
    if (!tab) return;
    clearTimeout(waiting.get(tab.id));
    waiting.set(tab.id, setTimeout(() => {
      waiting.delete(tab.id);
      refresh(tab.id).catch((error) => console.warn('[refresh]', error));
    }, BURST_MS));
  };
}
