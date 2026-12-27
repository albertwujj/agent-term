// The row at the top of the terminal: that its output is held, in the middle
// (paused-pill.js), and at the right the comments on it that wait to be sent
// (waiting-bar.js), with the terminal alone on screen; a document's or a review's bar
// counts those while one is.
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
      left: 0; right: 0; z-index: 8300; box-sizing: border-box; padding: 0 14px 1px; pointer-events: none;
      /* The pill is in the middle, until what waits needs the room. */
      display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto) minmax(max-content, 1fr); align-items: center; gap: 10px; font: 12px/14px system-ui, -apple-system, "Segoe UI", sans-serif;
      -webkit-app-region: no-drag;
    }
    .at-terminal-row[hidden], .at-terminal-row-controls[hidden] { display: none; }
    .at-terminal-row-controls > * { pointer-events: auto; }
    .at-terminal-row-controls .at-paused { grid-area: 1 / 2; }
    .at-terminal-row-controls[data-rows="0"] .at-paused { display: none; } /* the terminal is out of sight */
    .at-terminal-row-controls .terminal-comment-footer { grid-area: 1 / 3; justify-self: end; font: inherit; }
    .at-terminal-row-controls button, .at-terminal-row-controls .terminal-comment-footer button {
      font: inherit; color: #e8eaed; padding: 1px 10px; background: #2a2d32; border: 1px solid #42464d; border-radius: 4px; cursor: pointer;
    }
    .at-terminal-row-controls button:hover:not(:disabled), .at-terminal-row-controls .terminal-comment-footer button:hover:not(:disabled) { background: #363a41; }
    .at-terminal-row-controls .terminal-comment-footer button.terminal-comment-footer-count { padding: 1px 8px; color: #c9d1d9; }
    @media (max-width: 54em) { .at-terminal-row-controls:has(.terminal-comment-footer) .at-paused-more { display: none; } }
    body:has(.at-terminal-row:not([hidden])) .vb-shell.hidden { top: var(--at-terminal-row-top); --vb-collapsed-h: var(--at-terminal-row-height) !important; transition: none; } /* which it sets on itself */
    body:has(.vb-shell.hidden) .at-terminal-row-controls .terminal-comment-footer { margin-right: 26px; } /* its ✕ */
    /* What it says under the pointer is at the other end from the buttons. */
    body:has(.at-terminal-row:not([hidden])) .vb-shell.hidden .vb-bar { justify-content: flex-start; }
    body:has(.at-terminal-row:not([hidden])) .vb-shell.hidden .vb-bar .vb-close { margin-left: auto; }
  `;
  document.head.appendChild(style);
}

// host.geometry(): what placeOver takes. host.passage(): the first of the terminal's
// rows on screen that is being picked or written about, or -1: the row does not come
// over it, so while it has only that output is held to say, it stands aside.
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
      const { grid, ...over } = host.geometry();
      place = placeOver({ grid, ...over });
      controls.dataset.rows = place.rows;
      if (!controls.querySelector('.terminal-comment-footer')) {
        const passage = host.passage();
        const seen = (place.top - grid.top) / grid.cell - 0.95; // the first row not under a document
        if (!place.rows || (passage >= Math.max(0, seen) && passage < place.rows)) place = null;
      }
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
