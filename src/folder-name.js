// A window without a CLI, by the name of its shell's folder: on the Windows taskbar
// button, which has room for some ten letters, and on the Dock tile under the pointer.

// The last part of a path, `~` at home.
function folderName(folder, home = null) {
  const path = (folder || '').replace(/(.)\/+$/, '$1');
  if (home && path === home.replace(/(.)\/+$/, '$1')) return '~';
  return path === '/' ? path : path.split('/').pop();
}

// What a shell's prompt sets as the title in most Linux distributions, "user@host: path".
// With the path cut off by the button, every window would have the same. That holds after
// ssh too: which machine it is, the prompt says.
const PROMPT_TITLE = /^[^\s@:]+@[^\s@:]+: ?([~/].*)$/;
function shellTitle(title) {
  const [, folder] = PROMPT_TITLE.exec(title || '') || [];
  return folder ? folderName(folder) : title;
}

module.exports = { folderName, shellTitle };
