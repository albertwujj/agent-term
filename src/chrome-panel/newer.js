// Whether the extension's folder has moved on from what Chrome runs of it.
// AgentTerm writes the folder at each start (src/panel/setup.js). The page is
// Chrome's to read again whenever it loads. The manifest and the background script
// are read when the extension is, and loading that closes the panel, which only a
// press can open: that one is asked for.

const meta = (name, html) => (html.match(new RegExp(`<meta name="${name}" content="([^"]*)">`)) || [])[1];

// What to load again for a copy of the page: the 'extension', the 'page', or nothing.
export function newerIn(html) {
  const extension = meta('extension', html);
  if (extension && extension !== chrome.runtime.getManifest().version_name) return 'extension';
  const build = meta('build', html);
  return build && build !== document.querySelector('meta[name="build"]').content ? 'page' : null;
}

export function askToLoad(el) {
  const words = document.createElement('p');
  words.textContent = 'AgentTerm has a newer version of this panel. Loading it closes the panel: open it again from the toolbar.';
  const button = document.createElement('button');
  button.textContent = 'Load it';
  button.addEventListener('click', () => chrome.runtime.reload());
  el.replaceChildren(words, button);
}
