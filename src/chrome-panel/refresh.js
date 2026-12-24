// A page the agent says it changed (page-updates.js): the tab of this window
// that has it is loaded again where it is, without being brought to the front.
//
// Loading a page again loses what is being written in it, and whether anything
// is takes a look into the page. That is the user's to allow, one site at a
// time. Until then, and when there is unsent text, a row of the panel says that
// the page was updated and leaves the refresh to a press.

import { tabFor } from '../panel/page-match';

const SCRIPT = { id: 'typing', js: ['typing.js'], runAt: 'document_start', allFrames: true };
const BURST_MS = 200; // two links to one page, printed together, are one refresh

// A pattern takes no port, and one without it covers them all.
const siteOf = (url) => { const { protocol, hostname } = new URL(url); return `${protocol}//${hostname}/*`; };

export function createRefresh({ row }) {
  const waiting = new Map(); // a tab's id to the timer of its refresh
  let shown = null; // the tab the row is about

  function hide() {
    shown = null;
    row.hidden = true;
    row.replaceChildren();
  }
  function button(label, onPress) {
    const el = document.createElement('button');
    el.textContent = label;
    el.addEventListener('click', onPress);
    return el;
  }
  function show(tab, { unsent = false } = {}) {
    shown = tab.id;
    const text = document.createElement('span');
    text.textContent = `Updated: ${tab.title || tab.url}`;
    text.title = tab.title || tab.url;
    const buttons = [button('Refresh', () => { hide(); chrome.tabs.reload(tab.id).catch(() => {}); })];
    if (!unsent) {
      // Asked for in the press itself: Chrome wants one for it.
      buttons.push(button('Always refresh this site', () => {
        chrome.permissions.request({ origins: [siteOf(tab.url)] }).then(async (allowed) => {
          if (!allowed) return;
          await watchTyping();
          await refresh(tab.id);
        }).catch((error) => console.warn('[refresh]', error));
      }));
    }
    const close = button('✕', hide);
    close.setAttribute('aria-label', 'Dismiss');
    const parts = [text];
    if (unsent) {
      const why = document.createElement('small');
      why.textContent = 'You have text there that is not sent.';
      parts.push(why);
    }
    row.replaceChildren(...parts, ...buttons, close);
    row.hidden = false;
  }

  // From the start of each page of the sites allowed, also while no panel is open.
  async function watchTyping() {
    const { origins = [] } = await chrome.permissions.getAll();
    const [there] = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT.id] });
    if (!origins.length) { if (there) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT.id] }); return; }
    const script = { ...SCRIPT, matches: origins };
    if (there) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  }

  async function hasUnsent(tabId) {
    const target = { tabId, allFrames: true };
    await chrome.scripting.executeScript({ target, files: SCRIPT.js });
    const answers = await chrome.scripting.executeScript({ target, func: () => globalThis.agentTermTyping() });
    return answers.some(({ result }) => result);
  }

  async function refresh(tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.discarded) return; // loaded when it is next shown
    if (!await chrome.permissions.contains({ origins: [siteOf(tab.url)] })) { show(tab); return; }
    // A page that cannot be asked is left to the user as well.
    if (await hasUnsent(tabId).catch(() => true)) { show(tab, { unsent: true }); return; }
    if (shown === tabId) hide();
    await chrome.tabs.reload(tabId);
  }

  row.addEventListener('mousedown', (event) => event.preventDefault()); // the keyboard stays with the terminal
  chrome.tabs.onUpdated.addListener((id, { status }) => { if (id === shown && status === 'loading') hide(); });
  chrome.tabs.onRemoved.addListener((id) => { if (id === shown) hide(); });
  watchTyping().catch((error) => console.warn('[refresh]', error));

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
