// The toolbar button and its shortcut open and close the panel. Chrome opens a
// side panel on a press in Chrome only, never because AgentTerm asked.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// So that AgentTerm does not offer a panel that is here (src/panel/offer.js).
chrome.runtime.onInstalled.addListener(() => {
  chrome.runtime.sendNativeMessage('com.agentterm.panel', { type: 'installed' }).catch(() => {});
});
