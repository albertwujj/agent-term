// Tells someone who has Chrome but not the Chrome panel that there is one, after
// a web link has gone to their browser. The link never waits for it. Whichever
// browser is the default, links go to Chrome while the panel is open there.
//
// Nothing says which extensions Chrome has, so the extension says it is there:
// Chrome starts its helper when it is installed and when its panel takes a
// terminal, and the helper leaves SEEN_FILE (host.js), whether or not AgentTerm
// is open. Nothing says that it was removed; links open as before then.
//
// Installing it is once for a Chrome, not for a session, so closing the notice
// is an answer for every window from then on. Left alone, it is said again in
// the next window.

const fs = require('fs');
const path = require('path');
const { SEEN_FILE } = require('./wire');

const DOC_URL = 'https://github.com/albertwujj/agent-term/blob/main/docs/chrome-panel.md';
const DECLINED_FILE = 'offer-closed';

// `dir` is the panel's folder.
function createPanelOffer({ dir }) {
  let made = false;
  const has = (name) => fs.existsSync(path.join(dir, name));
  return {
    // The notice to show now that a link went to the default browser, or null.
    afterLink() {
      if (made || has(SEEN_FILE) || has(DECLINED_FILE)) return null;
      made = true;
      return { text: 'With its panel open, Chrome shows the links you click beside this terminal. Set it up:', linkLabel: 'docs/chrome-panel.md', url: DOC_URL };
    },
    decline() { fs.writeFileSync(path.join(dir, DECLINED_FILE), ''); },
  };
}

module.exports = { createPanelOffer, DOC_URL };
