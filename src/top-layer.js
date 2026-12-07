// What is drawn on the window (a toast, a chooser, the sessions picker) is
// under a view that fills the window or has the screen (src/full-view.js):
// the view is in the page's top layer, over everything in the document. An
// element shown as a popover by hand is in the top layer too, over whatever
// went in before it. So what has to be seen over a view is raised: shown as
// a popover while a view is up, and shown again when a view comes up over
// it. With no view up nothing is done to it, and it is where its own styles
// put it.
//
// A popover is given a size to its content, a margin, a border, padding and
// the system's colours. They are taken off in a rule of no weight, so every
// style the element has of its own stands.

const RAISED = 'at-raised';
const SURFACE = '.at-fullscreen-surface';
const tracked = new Set();

function ensureStyles() {
  if (document.getElementById('at-top-layer-style')) return;
  const style = document.createElement('style');
  style.id = 'at-top-layer-style';
  style.textContent = `
:where([popover].${RAISED}) {
  inset: auto; width: auto; height: auto; margin: 0; border: 0; padding: 0;
  overflow: visible; color: inherit; background: none;
}`;
  document.head.appendChild(style);
}

// Into the top layer, over what is in it now. An element already there is
// taken out and put back, which is what brings it to the front; a popover
// on its way out hands the keyboard to what had it when it was shown, and
// that is undone.
function lift(el) {
  if (typeof el.showPopover !== 'function') return;
  ensureStyles();
  const active = document.activeElement;
  try {
    if (el.hasAttribute('popover') && el.matches(':popover-open')) el.hidePopover();
    el.setAttribute('popover', 'manual');
    el.classList.add(RAISED);
    el.showPopover();
  } catch {
    el.removeAttribute('popover');
    el.classList.remove(RAISED);
  }
  if (active && active !== document.activeElement && active.isConnected) {
    try { active.focus({ preventScroll: true }); } catch {}
  }
}

// el, in the document: over any view from here on, for as long as it stays
// in the document.
function raise(el) {
  if (!el || !el.isConnected) return el;
  tracked.add(el);
  if (document.querySelector(SURFACE)) lift(el);
  return el;
}

// A view has come up: what was raised before it is over it again.
function raiseAll() {
  for (const el of tracked) {
    if (!el.isConnected) tracked.delete(el);
    else lift(el);
  }
}

module.exports = { raise, raiseAll };
