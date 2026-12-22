// Which page a link leads to, so that one open in a tab is shown again rather
// than opened twice. A review or an issue is one page however deep the link
// goes into it: a file, a patch set, a comment.
//
// `whole` is a link to the page and to no place in it: showing the tab is
// enough, and leaves the reader where they were.

const ITEMS = [
  // Gerrit: /c/<project>/+/<number>, and its short forms /<number> and /c/<number>.
  { shape: /^(.*?)\/c\/.+?\/\+\/(\d+)(.*)$/, key: (m) => `${m[1]}/${m[2]}`, rest: 3 },
  { shape: /^(.*?)\/(?:#\/)?(?:c\/)?(\d+)(\/?)$/, key: (m) => `${m[1]}/${m[2]}`, rest: 3 },
];
const FORGE = { shape: /^(.*\/(?:pull|issues|merge_requests)\/\d+)(?![\w-])(.*)$/, key: (m) => m[1], rest: 2 };

function pageOf(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const where = url.pathname + url.search + url.hash;
  for (const { shape, key, rest } of [FORGE, ...ITEMS]) {
    const match = where.match(shape);
    if (match) return { key: url.origin + key(match), whole: /^\/?$/.test(match[rest]) };
  }
  return { key: url.origin + url.pathname.replace(/\/$/, '') + url.search, whole: !url.hash };
}

// The tab to show for a link, and the address to give it if it is elsewhere in
// the page. null is a page no tab has.
function tabFor(raw, tabs) {
  const link = pageOf(raw);
  if (!link) return null;
  const same = tabs.filter((tab) => {
    const page = pageOf(tab.pendingUrl || tab.url);
    return page && page.key === link.key;
  });
  if (!same.length) return null;
  const tab = same.find((one) => one.active)
    || same.reduce((a, b) => ((b.lastAccessed || 0) > (a.lastAccessed || 0) ? b : a));
  const there = link.whole || (tab.pendingUrl || tab.url) === new URL(raw).href;
  return { id: tab.id, url: there ? null : raw };
}

module.exports = { pageOf, tabFor };
