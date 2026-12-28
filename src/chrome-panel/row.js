// A row of the panel over the terminal: what it has to say, and what there is
// to press.

export function createRow(row) {
  const button = (label, onPress) => {
    const el = document.createElement('button');
    el.textContent = label;
    el.addEventListener('click', onPress);
    return el;
  };
  row.addEventListener('mousedown', (event) => event.preventDefault()); // the keyboard stays with the terminal
  const hide = () => { row.hidden = true; row.replaceChildren(); };
  return {
    hide,
    // note: words, or a folder (folder.js), which goes below the buttons. buttons:
    // [label, onPress] each. onClose: the ✕ was pressed.
    show(text, { note = '', buttons = [], onClose = () => {} }) {
      const said = document.createElement('span');
      said.textContent = text;
      said.title = text;
      const parts = [said, ...buttons.map(([label, onPress]) => button(label, onPress))];
      if (note) {
        const small = document.createElement('small');
        const isFolder = typeof note !== 'string';
        small.append(note);
        small.classList.toggle('path', isFolder);
        parts.splice(isFolder ? parts.length : 1, 0, small);
      }
      const close = button('✕', () => { hide(); onClose(); });
      close.setAttribute('aria-label', 'Dismiss');
      row.replaceChildren(...parts, close);
      row.hidden = false;
    },
  };
}
