// The row at the top of the terminal: that its output is held, and the comments
// on it that wait to be sent, with what is done about each (waiting-bar.js). For
// the window with the terminal alone on screen; a document's or a review's bar says
// it while one is.
//
// It covers whole rows, from the title bar down, so that none is cut through, and
// the text stays where it is: what is newest is at the bottom. The title over it
// gives nothing up.
//
// A document that is rolled up leaves its bar in the very same place
// (viewer-band.js, .vb-shell.hidden): nothing to see until the pointer is there, or
// it flashes. The two are one: that bar takes this row's place and height, and lies
// between this row's ground and its buttons, so that a press beside them brings the
// document back, and its name, its flash and its ✕ are seen as ever.

const NEED_PX = 24; // its buttons and the line under them

// Which rows it covers. top: where it begins. grid: the terminal's text, { top,
// bottom, cell }. A band that leaves no rows below it (an image's, at full) has the
// row over it, at `first`.
function placeOver({ top, grid, first }) {
  const rows = Math.max(1, Math.ceil((top + NEED_PX - grid.top) / grid.cell - 0.05));
  const bottom = grid.top + rows * grid.cell;
  if (bottom + grid.cell > grid.bottom) return { top: first, bottom: first + NEED_PX, rows: 0 };
  return { top, bottom, rows };
}

let styled = false;
function ensureStyles() {
  if (styled) return;
  styled = true;
  const style = document.createElement('style');
  style.textContent = `
    .at-terminal-row, .at-terminal-row-controls { position: fixed; top: var(--at-terminal-row-top); height: var(--at-terminal-row-height); }
    .at-terminal-row { left: 0; right: 0; z-index: 8190; background: #1b1d21; border-bottom: 1px solid #34373d; }
    .at-terminal-row-controls {
      right: 0; z-index: 8300; max-width: 100vw; box-sizing: border-box; padding: 0 14px 1px;
      display: flex; align-items: center; gap: 10px; font: 12px/14px system-ui, -apple-system, "Segoe UI", sans-serif;
      -webkit-app-region: no-drag;
    }
    .at-terminal-row[hidden], .at-terminal-row-controls[hidden] { display: none; }
    .at-terminal-row-controls .terminal-comment-footer { font: inherit; }
    .at-terminal-row-controls button, .at-terminal-row-controls .terminal-comment-footer button {
      font: inherit; color: #e8eaed; padding: 2px 10px; background: #2a2d32; border: 1px solid #42464d; border-radius: 4px; cursor: pointer;
    }
    .at-terminal-row-controls button:hover:not(:disabled), .at-terminal-row-controls .terminal-comment-footer button:hover:not(:disabled) { background: #363a41; }
    .at-terminal-row-controls .terminal-comment-footer button.terminal-comment-footer-count { background: none; border-color: transparent; color: #c9d1d9; }
    .at-terminal-row-controls .terminal-comment-footer button.terminal-comment-footer-send { background: #1f883d; border-color: #2c974b; color: #f0f2f5; }
    .at-terminal-row-controls .terminal-comment-footer button.terminal-comment-footer-send:hover:not(:disabled) { background: #2c974b; }
    .at-terminal-row-controls .at-paused-more { display: inline; } /* there is the room */
    body:has(.at-terminal-row:not([hidden])) .vb-shell.hidden { top: var(--at-terminal-row-top); --vb-collapsed-h: var(--at-terminal-row-height) !important; transition: none; } /* which it sets on itself */
    body:has(.vb-shell.hidden) .at-terminal-row-controls { padding-right: 40px; } /* its ✕ */
    /* What it says under the pointer is at the other end from the buttons. */
    body:has(.at-terminal-row:not([hidden])) .vb-shell.hidden .vb-bar { justify-content: flex-start; }
    body:has(.at-terminal-row:not([hidden])) .vb-shell.hidden .vb-bar .vb-close { margin-left: auto; }
  `;
  document.head.appendChild(style);
}

// host.geometry(): what placeOver takes. host.passage(): the first of the terminal's
// rows on screen that is being picked or written about, or -1: the row comes over
// none of those, so while it has only that output is held to say, it stands aside.
function createTerminalRow(host) {
  ensureStyles();
  const ground = document.createElement('div');
  ground.className = 'at-terminal-row';
  const controls = document.createElement('div');
  controls.className = 'at-terminal-row-controls';
  ground.hidden = true;
  controls.hidden = true;
  for (const el of [ground, controls]) el.addEventListener('mousedown', (event) => event.preventDefault()); // typing stays where it was
  document.body.append(ground, controls);
  let at = null;

  function sync() {
    let place = null;
    if (controls.childElementCount) {
      place = placeOver(host.geometry());
      const passage = controls.querySelector('.terminal-comment-footer') ? -1 : host.passage();
      if (passage >= 0 && passage < place.rows) place = null;
    }
    const was = at;
    at = place;
    ground.hidden = !place;
    controls.hidden = !place;
    if ((was && was.top) === (place && place.top) && (was && was.bottom) === (place && place.bottom)) return;
    const { style } = document.body;
    if (place) {
      style.setProperty('--at-terminal-row-top', `${place.top}px`);
      style.setProperty('--at-terminal-row-height', `${place.bottom - place.top}px`);
    } else {
      style.removeProperty('--at-terminal-row-top');
      style.removeProperty('--at-terminal-row-height');
    }
  }
  // What it has to say comes and goes in it.
  new MutationObserver(sync).observe(controls, { childList: true });
  return { controls, sync, bottom: () => (at ? at.bottom : 0) };
}

module.exports = { createTerminalRow, placeOver };
