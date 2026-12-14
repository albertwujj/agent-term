// The middle button anywhere on the terminal goes back to where the CLI is
// writing, with the keyboard in it (toEnd). That includes a path or a link
// under the pointer: neither has anything of its own for this button, and
// output is full of them.
function attachTerminalMouseShortcuts({ screenElement, toEnd }) {
  if (!screenElement) return;

  screenElement.addEventListener('mousedown', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    toEnd();
  });
}

module.exports = {
  attachTerminalMouseShortcuts,
};
