// That the terminal's output is held, and the way to let it go: a pill at the top
// of the terminal, in the middle, and the same wherever the terminal is: over its
// first rows in the window (terminal-row.js), in the strip over it beside a
// document or a review (terminal-dock.js), and over it in Chrome's panel. It is the
// terminal's alone to say, so no document's bar has it.
//
// All of it is the button: a passage is picked out by accident as easily as on
// purpose, so the way back is wide and says itself.

let styled = false;
function ensureStyles() {
  if (styled) return;
  styled = true;
  const style = document.createElement('style');
  // :not(#_) weighs as an id: over the rules each place has for its buttons.
  style.textContent = `
    .at-paused { display: flex; align-items: center; }
    .at-paused:not(#_) {
      flex: 0 1 auto; gap: 8px; box-sizing: border-box; width: auto; min-width: 0; padding: 3px 12px;
      border: 1px solid rgba(138, 180, 248, 0.45); border-radius: 999px; background: #26303f; color: #dbe6fb;
      font: 12px/14px system-ui, -apple-system, "Segoe UI", sans-serif; white-space: nowrap; cursor: pointer;
    }
    .at-paused:not(#_):hover { background: #32405a; }
    .at-paused::before { content: ''; flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #8ab4f8; }
    .at-paused > span { min-width: 0; overflow-x: clip; text-overflow: ellipsis; } /* sideways alone: some fonts' letters are taller than the line */
  `;
  document.head.appendChild(style);
}

// The element is in the page while output is held, and says so by being there.
// Where there is little room its place hides the words in .at-paused-more.
// set({ esc }): whether that key does it from where the reader is.
function createPausedPill({ onResume }) {
  ensureStyles();
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'at-paused';
  el.title = 'Show the output that is waiting';
  el.addEventListener('mousedown', (event) => event.preventDefault()); // the keyboard stays where it is
  el.addEventListener('click', () => onResume());
  const words = el.appendChild(document.createElement('span'));
  words.setAttribute('role', 'status');
  const say = (text, className = '') => {
    const one = words.appendChild(document.createElement('span'));
    one.className = className;
    one.textContent = text;
    return one;
  };
  say('Output paused — ');
  const keys = [say('Esc'), say(', right-click', 'at-paused-more'), say(' or ')];
  say('click here to resume');
  return { el, set({ esc = true } = {}) { for (const one of keys) one.hidden = !esc; } };
}

module.exports = { createPausedPill };
