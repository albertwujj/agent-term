// A folder on a line of its own (.path in panel.html): one too long for the panel loses
// its start, so that its own name is in sight. And the line as the choice between several,
// which is Chrome's own menu.

import { shortFolder } from '../page-launch';

export function folderText(folder, home) {
  const text = document.createElement('bdi');
  text.dir = 'ltr';
  text.textContent = shortFolder(folder, home);
  text.title = folder;
  return text;
}

// folders: with one there is nothing to choose. onChoose(folder).
export function folderLine({ folder, folders, home, onChoose }) {
  const el = document.createElement('div');
  el.className = 'folder';
  const line = document.createElement('p');
  line.className = 'path';
  line.append(folderText(folder, home));
  el.append(line);
  if (folders.length < 2) return el;
  const menu = document.createElement('select');
  menu.setAttribute('aria-label', 'Folder');
  menu.append(...folders.map((one) => new Option(shortFolder(one, home), one, false, one === folder)));
  menu.addEventListener('change', () => onChoose(menu.value));
  el.append(menu);
  return el;
}
