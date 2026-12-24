// Tells the user, after a web link has gone to their browser, that it could have
// opened beside the terminal: that this takes Chrome, how to set the Chrome panel
// up, or, for who has it, that it is closed. The link never waits for it. Whichever
// browser is the default, links go to Chrome while the panel is open there.
//
// Nothing says which extensions Chrome has, so the extension says it is there:
// Chrome starts its helper when it is installed and when its panel takes a
// terminal, and the helper leaves SEEN_FILE (host.js), whether or not AgentTerm
// is open. Nothing says that it was removed, so every notice links to the page
// that sets it up.
//
// Each is known once it was read, whatever the session, so closing it is an
// answer for every window from then on. Left alone, it is said again in the
// next window.

const fs = require('fs');
const path = require('path');
const { SEEN_FILE } = require('./wire');

const DOC_URL = 'https://github.com/albertwujj/agent-term/blob/main/docs/chrome-panel.md';
const LINK = { linkLabel: 'docs/chrome-panel.md', url: DOC_URL };

// `dir` is the panel's folder. `chrome`: whether there is a Chrome here.
function createPanelOffer({ dir, chrome = true, platform = process.platform }) {
  const install = {
    closed: 'chrome-offer-closed',
    text: 'With Google Chrome installed, the links you click can open beside this terminal. How it works:',
  };
  const setUp = {
    closed: 'offer-closed',
    text: 'With its panel open, Chrome shows the links you click beside this terminal. Set it up:',
  };
  const open = {
    closed: 'reminder-closed',
    text: 'Links open beside this terminal while its panel is open in Chrome. '
      + `Press ${platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Shift+Y there to open it. More:`,
  };
  const made = new Set();
  let last = null;
  const has = (name) => fs.existsSync(path.join(dir, name));
  return {
    // The notice to show now that a link went to the default browser, or null.
    afterLink() {
      const notice = !chrome ? install : has(SEEN_FILE) ? open : setUp;
      if (made.has(notice) || has(notice.closed)) return null;
      made.add(notice);
      last = notice;
      return { text: notice.text, ...LINK };
    },
    // The one shown last was closed.
    decline() {
      if (!last) return;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, last.closed), '');
    },
  };
}

module.exports = { createPanelOffer, DOC_URL };
