// The panel is light beside a light page and dark beside a dark one: the two
// share an edge down the whole window, and black against white is the hardest
// one a screen can show. Its own colours are the dark ones, and it is turned
// over as a whole, as the terminal is beside a document (terminal-dock.js).
//
// The page in front says which it is (ground.js). One that cannot be looked into,
// such as Chrome's own, goes by Chrome's setting. Between two pages the panel
// stays as it was until the next has said.

import { TURNED, TURNED_WASH } from '../terminal-theme';

const FADE_MS = 160;
const LIGHT = '#eff3f9'; // the panel's ground, turned over, under the wash

// changed(dark): it is the other now.
export function createTheme({ changed }) {
  const chromes = matchMedia('(prefers-color-scheme: dark)');
  let dark = null;
  let port = null; // to the page in front, if it can be looked into
  let looks = 0;

  const style = document.createElement('style');
  style.textContent = `
    body { transition: filter ${FADE_MS}ms ease; }
    html::after { content: ''; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
      background: ${TURNED_WASH}; mix-blend-mode: multiply; opacity: 0; transition: opacity ${FADE_MS}ms ease; }
    html.light { background: ${LIGHT}; }
    html.light body { filter: ${TURNED}; }
    html.light::after { opacity: 1; }
    @media (prefers-reduced-motion: reduce) { body, html::after { transition: none; } }
  `;
  document.head.append(style);

  function set(next) {
    if (next === dark) return;
    const isFirst = dark === null;
    dark = next;
    document.documentElement.classList.toggle('light', !dark);
    if (!isFirst) changed(dark);
  }
  function leave() {
    if (port) port.disconnect();
    port = null;
  }
  async function look(tabId) {
    looks += 1;
    const mine = looks;
    try {
      if (tabId === null) throw new Error('no tab');
      await chrome.scripting.executeScript({ target: { tabId }, files: ['ground.js'], injectImmediately: true });
    } catch {
      const tab = tabId === null ? null : await chrome.tabs.get(tabId).catch(() => null);
      if (mine !== looks || (tab && tab.status === 'loading')) return; // it is looked into again once it has loaded
      leave();
      set(chromes.matches);
      return;
    }
    if (mine !== looks) return;
    leave();
    const to = chrome.tabs.connect(tabId, { frameId: 0, name: 'agent-term-ground' });
    port = to;
    to.onMessage.addListener((message) => { if (port === to) set(message.dark); });
    to.onDisconnect.addListener(() => { if (port === to) port = null; });
  }
  chromes.addEventListener('change', () => { if (!port) set(chromes.matches); });

  set(chromes.matches);
  return { look, isDark: () => dark };
}
