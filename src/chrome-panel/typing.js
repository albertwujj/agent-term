// Runs in every web page, from its start, and says when asked (refresh.js)
// whether the page holds text the user typed and has not sent: loading it again
// would lose that. Nothing of the text leaves the page.
//
// It goes by what was typed since the page loaded and is still in its box. A
// draft that is saved, or a box the site filled itself, is not the user's to
// lose. In a page that was open before this was, that is not known, and any
// larger box with text in it counts.
(() => {
  if (globalThis.agentTermTyping) return;
  const fromStart = document.readyState === 'loading';
  const typed = new Set();
  addEventListener('input', (event) => { if (event.isTrusted) typed.add(event.composedPath()[0]); }, true);

  const LINE = /^(?:text|email|url|tel|number)$/;
  const isSearch = (box) => /^(?:searchbox|combobox)$/.test(box.getAttribute('role') || '');
  const holds = (box) => {
    if (!box.isConnected || isSearch(box)) return false;
    if (box.isContentEditable) return !!box.textContent.trim();
    return (box.localName === 'textarea' || (box.localName === 'input' && LINE.test(box.type))) && !!box.value.trim();
  };
  function* boxes(root) {
    for (const element of root.querySelectorAll('*')) {
      if (element.localName === 'textarea' || element.hasAttribute('contenteditable')) yield element;
      if (!(element instanceof HTMLElement)) continue; // an icon's, which Chrome refuses to look into
      const inside = chrome.dom.openOrClosedShadowRoot(element);
      if (inside) yield* boxes(inside);
    }
  }
  globalThis.agentTermTyping = () => [...typed].some(holds) || (!fromStart && [...boxes(document)].some(holds));
})();
