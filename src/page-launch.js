// A session started on a web page, from the Chrome panel: the line that names the page
// in its CLI's prompt.
//
// The CLI starts on nothing, and the line is pasted in its prompt once it has one
// (fillPageLine in main.js), for the user to write their request under. Nothing is sent
// before they press Enter. Claude Code could have the text from its start (--prefill),
// but warns of it there, and Codex could not. The line is none of the user's words, so
// the session is not named by it.
//
// The title is whatever the page's author wrote. So it and the address have no control
// character, which could end the paste and act as a key, and name no file to read. Nor
// does either begin the prompt, where a / or a ! is a command.

const { pageOf } = require('./panel/page-match');
const { namesNoFile } = require('./own-words');

const PAGE_CLIS = ['claude', 'codex'];
const LONGEST_TITLE = 120;
const LONGEST_URL = 2000;

function cleanTitle(title) {
  const text = String(title || '').replace(/[\p{C}\p{Z}]+/gu, ' ').replace(/"/g, '”').trim();
  const letters = Array.from(text);
  return letters.length > LONGEST_TITLE ? `${letters.slice(0, LONGEST_TITLE).join('').trim()}…` : text;
}

function cleanUrl(raw) {
  if (!pageOf(raw)) return null;
  const url = new URL(raw);
  url.username = '';
  url.password = '';
  return url.href.length > LONGEST_URL ? null : url.href;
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

// Without a web page there is none.
const pageLine = ({ url, title }) => (url ? namesNoFile(`Web page ${url}${title ? ` "${title}"` : ''}:`) : null);

module.exports = { PAGE_CLIS, pageToStart, startFolders, shortFolder, pageLine };
