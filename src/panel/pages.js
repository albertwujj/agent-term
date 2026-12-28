// Which web pages a session is about, for the Chrome panel to show the session
// of the page in front (whose-page.js).
//
// A page is the session's own where the user made it so: by a link clicked in
// the session, by choosing the session beside the page, or by typing in it there
// with the page's address in the conversation. Those are kept with the session,
// which goes on in another window after a restart or a resume. An address that is
// only in the conversation is less: it is worth an offer, and is found again
// when the CLI prints the conversation again.

const fs = require('fs');
const path = require('path');
const { pageOf } = require('./page-match');

const MOST = 100; // the pages kept for a session
const KEPT_MS = 90 * 24 * 60 * 60 * 1000;

function createPages({ dir, sessionId = () => null, log = () => {} }) {
  let id = null; // the session these are of; null until it has one
  let own = new Map(); // a page's key to { url, at }, the last used last
  let mentioned = new Set();

  const fileOf = (session) => path.join(dir, `${session}.json`);
  function read(session) {
    try { return new Map(JSON.parse(fs.readFileSync(fileOf(session), 'utf8')).map(({ key, url, at }) => [key, { url, at }])); }
    catch { return new Map(); }
  }
  function save() {
    if (id === null) return;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(fileOf(id), JSON.stringify([...own].map(([key, page]) => ({ key, ...page }))), { mode: 0o600 });
    } catch (err) { log(`[panel] pages not kept: ${err && err.message}`); }
  }
  // To be called as soon as the window has another session: a page that came to be its own
  // before that is the first one's alone.
  function sync() {
    const now = sessionId();
    if (now === id) return;
    if (id !== null) { own = new Map(); mentioned = new Set(); }
    id = now;
    if (id === null) return;
    const early = own; // from before it had an id
    own = read(id);
    for (const [key, page] of early) own.set(key, page);
    if (early.size) save();
  }
  try {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (Date.now() - fs.statSync(file).mtimeMs > KEPT_MS) fs.rmSync(file, { force: true });
    }
  } catch {} // none kept yet

  return {
    sync,
    // The CLI ended, maybe with no session.
    clear() {
      sync();
      if (id === null) { own = new Map(); mentioned = new Set(); }
    },
    // chosen: a link clicked, or the session chosen there. Otherwise the user
    // typed in the session beside the page.
    used(url, { chosen = false } = {}) {
      const page = pageOf(url);
      if (!page) return;
      sync();
      if (!chosen && !mentioned.has(page.key) && !own.has(page.key)) return;
      own.delete(page.key);
      own.set(page.key, { url, at: Date.now() });
      if (own.size > MOST) own.delete(own.keys().next().value);
      save();
    },
    mentioned(url) {
      const page = pageOf(url);
      if (!page) return;
      sync();
      mentioned.add(page.key);
    },
    // { at }: when the page was last made the session's own, 0 for one that is
    // only mentioned. null: the session has nothing to do with it.
    of(url) {
      const page = pageOf(url);
      if (!page) return null;
      sync();
      if (own.has(page.key)) return { at: own.get(page.key).at };
      return mentioned.has(page.key) ? { at: 0 } : null;
    },
    recent(count = 3) {
      sync();
      return [...own.values()].slice(-count).reverse().map(({ url }) => url);
    },
  };
}

module.exports = { createPages };
