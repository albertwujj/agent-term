// A session started on a web page, from the Chrome panel: the line that starts its
// CLI with a first prompt that names the page.
//
// The prompt is a notice from AgentTerm and says so, as it stands where the user's own
// do. It is none of theirs: nothing is recorded or named by it, and the session is the
// one of their first prompt. It asks the CLI to wait, which takes the word: told only
// that more will follow, Claude Code often reads the page at once, and its question
// whether it may gets the keys of a user who is typing. Claude Code could have the text
// unsent in its prompt instead (--prefill), but warns of it there.
//
// The title is whatever the page's author wrote, and the line is typed at a shell.
// So the title and the address have nothing in them that ends a quoted string in any
// shell (fish reads a backslash there), no control character, which a shell acts on
// as a key, and no @, which in a prompt names a file to read. Nor does either begin
// the prompt, where a / or a ! is a command. The notice's own apostrophe is a ’ for the
// same reason.

const { pageOf } = require('./panel/page-match');

const PAGE_CLIS = ['claude', 'codex'];
const LONGEST_TITLE = 120;
const LONGEST_URL = 2000;

function cleanTitle(title) {
  const text = String(title || '').replace(/[\p{C}\p{Z}\\@]+/gu, ' ').replace(/['`]/g, '’').replace(/"/g, '”').trim();
  const letters = Array.from(text);
  return letters.length > LONGEST_TITLE ? `${letters.slice(0, LONGEST_TITLE).join('').trim()}…` : text;
}

function cleanUrl(raw) {
  if (!pageOf(raw)) return null;
  const url = new URL(raw);
  url.username = '';
  url.password = '';
  const text = url.href.replace(/'/g, '%27').replace(/\\/g, '%5C');
  return text.length > LONGEST_URL ? null : text;
}

// What a panel asks for, or a window is started with. null: it is no CLI this is for.
// The url is null where the tab has no web page, as an empty one: the CLI starts on
// nothing. tab: Chrome's id of the tab it is for. folder: where, or null for no choice.
function pageToStart({ cli, url, title, tab, folder } = {}) {
  if (!PAGE_CLIS.includes(cli)) return null;
  const address = cleanUrl(url);
  const words = address ? cleanTitle(title) : '';
  return {
    cli, url: address, title: words === address ? '' : words, tab: Number.isInteger(tab) ? tab : null,
    folder: typeof folder === 'string' && folder.startsWith('/') ? folder : null,
  };
}

// The folders the panel offers for it. First the one it starts in without a choice: that
// of the shell in the window asked, or else the one a session was used in last. Then those
// of the windows in sight.
function startFolders(asked, inSight) {
  const first = asked && (asked.shell || asked.startsIn);
  return [...new Set([first, ...inSight.map(({ shell, cwd }) => shell || cwd)].filter(Boolean))];
}
const shortFolder = (folder, home) => (home && (folder === home || folder.startsWith(`${home}/`)) ? `~${folder.slice(home.length)}` : folder);

function pageLaunch({ cli, url, title }) {
  if (!url) return cli;
  const page = title ? `${url} "${title}"` : url;
  return `${cli} '[Notice from terminal host] Session started from the web page ${page}. Wait for the user’s instructions.'`;
}

module.exports = { PAGE_CLIS, pageToStart, startFolders, shortFolder, pageLaunch };
