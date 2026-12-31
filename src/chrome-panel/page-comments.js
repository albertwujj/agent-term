// Comments on the web page beside the panel. While the terminal is here, the
// pages the user is on have a button by what they pick out (page.js), and what
// is written in the box there is a comment as those on the output are
// (terminal-comments.js): it waits with them, goes where the terminal goes, and
// is sent in the one message.
//
// The box is a frame of the extension's own (box.js) and tells the panel what is
// written in it straight, past the page. Every panel hears of every box, and one
// that is not of its page is another panel's.
//
// left(tab): the box in that tab is gone. used(): the user is at it. onPage(): they are
// at the page. sent(url):
// a comment on that page went to the CLI. dark: how the panel looks at first,
// which the button and the box go by, and lookIs(dark) says of a change.

const LEAST = { width: 240, height: 160 }; // a frame of the page with less has no room for the box

export function createPageComments({ comments, dark, isLive, used, onPage, sent, left }) {
  const pages = new Map(); // the documents that have a button, by Chrome's id: { tabId, tell, end }
  const looking = new Map(); // by tab, the last look into it
  let open = null; // the box: { key, page, url, comment, port }
  let told = '[]';

  async function lookInto(tabId) {
    if (!isLive()) return;
    const at = { injectImmediately: true };
    const frames = await chrome.scripting.executeScript({
      ...at, target: { tabId, allFrames: true }, args: [LEAST], func: ({ width, height }) => innerWidth >= width && innerHeight >= height,
    });
    const documentIds = frames.filter(({ documentId, result }) => result && !pages.has(documentId)).map(({ documentId }) => documentId);
    if (!documentIds.length) return;
    await chrome.scripting.executeScript({ ...at, target: { tabId, documentIds }, files: ['page.js'] });
    if (!isLive()) return;
    for (const documentId of documentIds) connect(tabId, documentId);
  }
  function connect(tabId, documentId) {
    const port = chrome.tabs.connect(tabId, { documentId, name: 'agent-term-page' });
    let isThere = true;
    const page = {
      tabId,
      tell: (message) => { if (isThere) port.postMessage(message); },
      end() { isThere = false; port.disconnect(); },
    };
    pages.set(documentId, page);
    port.onMessage.addListener((message) => heard(page, message));
    port.onDisconnect.addListener(() => {
      isThere = false;
      if (pages.get(documentId) === page) pages.delete(documentId);
      if (open && open.page === page) open.comment.leave(); // what was written waits
    });
    page.tell({ type: 'look', dark });
    page.tell({ type: 'marks', keys: JSON.parse(told) });
  }

  async function heard(page, { type, key, selectedText, before, after }) {
    if (type === 'left') { if (open && open.key === key) open.comment.leave(); return; }
    if (type === 'used') { onPage(); return; }
    if (type !== 'write') return;
    const { url, title } = await chrome.tabs.get(page.tabId);
    if (!isLive() || ![...pages.values()].includes(page)) return;
    const box = { key, page, url, port: null };
    const end = () => {
      if (open === box) open = null;
      page.tell({ type: 'close', key });
      left(page.tabId);
    };
    box.comment = comments.writeElsewhere({ selectedText, page: { key, url, title, before, after } }, end);
    open = box;
    page.tell({ type: 'open', key });
  }

  chrome.runtime.onConnect.addListener((port) => {
    const box = open;
    if (!box || box.port || port.name !== `agent-term-box ${box.key}` || port.sender.origin !== location.origin) return;
    box.port = port;
    port.onMessage.addListener(async ({ type, text, height, toPrompt }) => {
      if (open !== box) return;
      if (type === 'text') { used(); box.comment.typed(text); }
      else if (type === 'size') box.page.tell({ type: 'size', key: box.key, height });
      else if (type === 'keyboard') box.page.tell({ type: 'keyboard', key: box.key });
      else if (type === 'drop') box.comment.drop();
      else if (type === 'send') {
        used();
        let why = '';
        await box.comment.send({ toPrompt, refused: (said) => { why = said; } });
        if (open === box) port.postMessage({ type: 'unsent', why }); else sent(box.url);
      }
    });
    port.onDisconnect.addListener(() => { if (open === box) box.comment.leave(); }); // the page took it away
    port.postMessage({ type: 'open', others: box.comment.others, dark });
  });

  return {
    // The page in front, or one that has loaded there. Not every page can be
    // looked into: Chrome's own, or a site the user keeps it from.
    look(tabId) {
      if (tabId === null || !isLive()) return;
      const look = (looking.get(tabId) || Promise.resolve()).then(() => lookInto(tabId)).catch(() => {});
      looking.set(tabId, look);
      look.then(() => { if (looking.get(tabId) === look) looking.delete(tabId); });
    },
    // Which comments wait may be other now: only those are marked.
    changed() {
      const keys = JSON.stringify(comments.pending().filter(({ page }) => page).map(({ page }) => page.key).sort());
      if (keys === told) return;
      told = keys;
      for (const { tell } of pages.values()) tell({ type: 'marks', keys: JSON.parse(keys) });
    },
    lookIs(now) {
      dark = now;
      for (const { tell } of pages.values()) tell({ type: 'look', dark });
      if (open && open.port) open.port.postMessage({ type: 'look', dark });
    },
    // The tab is with no session any more.
    leave(tabId) {
      for (const [documentId, page] of pages) {
        if (page.tabId !== tabId) continue;
        page.end();
        pages.delete(documentId);
        if (open && open.page === page) open.comment.leave();
      }
    },
    isWriting: (tabId) => !!open && open.page.tabId === tabId,
    // The terminal is gone from here.
    off() {
      for (const { end } of pages.values()) end();
      pages.clear();
      told = '[]';
    },
  };
}
