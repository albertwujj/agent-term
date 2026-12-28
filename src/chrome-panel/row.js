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
    // note: words, or a folder (folder.js). buttons: [label, onPress] each. onClose: the
    // ✕ was pressed.
    show(text, { note = '', buttons = [], onClose = () => {} }) {
      const said = document.createElement('span');
      said.textContent = text;
      said.title = text;
      const parts = [said];
      if (note) {
        const small = document.createElement('small');
        small.append(note);
        small.classList.toggle('path', typeof note !== 'string');
        parts.push(small);
      }
      const close = button('✕', () => { hide(); onClose(); });
      close.setAttribute('aria-label', 'Dismiss');
      row.replaceChildren(...parts, ...buttons.map(([label, onPress]) => button(label, onPress)), close);
      row.hidden = false;
    },
  };
}
