// The toolbar button and its shortcut open and close the panel. Chrome opens a
// side panel on a press in Chrome only, never because AgentTerm asked.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
