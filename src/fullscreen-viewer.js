const { raiseAll } = require('./top-layer');

function createFullscreenViewer() {
  let current = null;

  // Removing the panel is what ends its full screen: Chromium leaves full
  // screen when the full-screen element leaves the document, and the window
  // follows, also when it is still animating in. exitFullscreen() is not used:
  // on macOS an exit requested during the window's enter animation is dropped,
  // the page is never told, and its promise never settles, so a close that
  // waited on it left the viewer up and deaf to every later Esc.
  function close(restoreFocus = true) {
    if (!current) return;
    const { panel, listeners, focus, onClose } = current;
    current = null;
    listeners.abort();
    panel.remove();
    if (restoreFocus) {
      if (focus?.isConnected) focus.focus({ preventScroll: true });
      onClose();
    }
  }

  function open(panel, { label, initialFocus, onClose, onKeydown }) {
    if (current) return null;
    ensureStyles();
    const closeButton = panel.querySelector('[data-close]');
    const focus = document.activeElement;
    const listeners = new window.AbortController();
    const { signal } = listeners;
    current = { panel, listeners, focus, onClose };
    // at-fullscreen-surface: the shell's own keys stand down under anything
    // that owns the screen (the md viewer's full-screen table carries it too).
    panel.classList.add('at-fullscreen-viewer', 'at-fullscreen-surface', 'at-modal-overlay');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', label);
    closeButton.addEventListener('click', () => close(), { signal });
    document.body.appendChild(panel);
    (initialFocus || closeButton).focus({ preventScroll: true });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        close();
      } else if (event.key === 'Tab') {
        const controls = Array.from(panel.querySelectorAll('button, a[href], [tabindex="0"]'));
        const index = controls.indexOf(document.activeElement);
        const next = event.shiftKey ? Math.max(0, index) - 1 : index + 1;
        controls[(next + controls.length) % controls.length].focus();
      } else if (!onKeydown?.(event)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { signal, capture: true });
    let enteredFullscreen = false;
    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement === panel) enteredFullscreen = true;
      else if (enteredFullscreen) close();
    }, { signal });
    // Where a view fills the window (preload.js, viewsFillWindow) the panel
    // goes into the window's top layer, over a table or a column already
    // there (src/full-view.js); elsewhere it asks for the screen.
    if (window.pty?.viewsFillWindow && typeof panel.showPopover === 'function') {
      panel.setAttribute('popover', 'manual');
      panel.showPopover();
      raiseAll(); // the hub's dot and a toast are over it, as over a view
    } else {
      panel.requestFullscreen?.().catch(() => {});
    }
    return signal;
  }

  return { open, close, isOpen: () => !!current };
}

function ensureStyles() {
  if (document.getElementById('at-fullscreen-viewer-style')) return;
  const style = document.createElement('style');
  style.id = 'at-fullscreen-viewer-style';
  style.textContent = `
    /* The sizes and edges a popover is given by default are taken off:
       in the window's top layer the panel is the box that fills it. */
    .at-fullscreen-viewer {
      position: fixed; inset: 0; z-index: 10001; display: flex;
      flex-direction: column; background: #15181d; color: #f0f2f5;
      width: auto; height: auto; margin: 0; border: 0; padding: 0; overflow: visible;
      font: 13px system-ui, sans-serif;
    }
    /* Filling the window, it begins under the session's bar, as a view
       does (full-view.js). */
    .at-fullscreen-viewer:popover-open { top: var(--at-view-top, 0px); }
    .at-fullscreen-toolbar {
      display: flex; align-items: center; justify-content: flex-end;
      flex-wrap: wrap; flex: 0 0 auto; gap: 6px; padding: 4.5px 10px; background: #30343c;
    }
    .at-fullscreen-toolbar button {
      padding: 3px 9px; border: 1px solid #696f79; border-radius: 4px;
      background: #454b55; color: inherit; cursor: pointer; font: inherit; line-height: 15px;
    }
    .at-fullscreen-toolbar button:hover { background: #565e6a; }
  `;
  document.head.appendChild(style);
}

module.exports = { createFullscreenViewer };
