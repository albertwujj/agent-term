// A session started on a web page, from the Chrome panel: the line that starts its
// CLI with the page in the first prompt.
//
// Claude Code has the text in its prompt and waits, for the user to say what they
// want and press Enter. It drops a space at the end, so that is typed once it runs
// (noteStartWords in main). Where it takes no key yet, as at a question it starts with,
// what the user types comes right after the text, and must not run into an address: so
// the title comes last. Codex has no such option: it is sent the text, which asks it
// to wait.
//
// The title is whatever the page's author wrote, and the line is typed at a shell.
// So the title and the address have nothing in them that ends a quoted string in any
// shell (fish reads a backslash there), no control character, which a shell acts on
// as a key, and no @, which in a prompt names a file to read. Nor does either begin
// the prompt, where a / or a ! is a command.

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

// words: what the session is named by, the page's title first of all. sent: whether
// the CLI starts on it, or has it wait in the prompt.
function pageLaunch({ cli, url, title }) {
  if (!url) return { line: cli, words: '', sent: false };
  const words = title || url;
  const page = title ? `${url} "${title}"` : url;
  if (cli === 'codex') {
    return { line: `codex 'This session is about the web page ${page} - wait for what I ask about it.'`, words, sent: true };
  }
  return { line: `claude --prefill 'Web page ${page}${title ? '' : ' '}:'`, words, sent: false };
}

module.exports = { PAGE_CLIS, pageToStart, startFolders, shortFolder, pageLaunch };
