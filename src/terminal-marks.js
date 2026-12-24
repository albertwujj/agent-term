// The marks a comment on terminal output leaves on its passage, for the
// window's terminal and the Chrome panel's (terminal-comments.js).
//
// The comment mark: the band that says "this is what the comment is about".
//
// It is painted by us rather than left to xterm's own selection colour, because
// that colour cannot carry the mark over the one kind of output that has a
// background of its own — a diff's added/removed rows. The WebGL renderer
// (Windows) blends the selection into a cell that already has a background at
// half strength, so a selection over a green diff row moves the pixels about a
// quarter as far as over a plain row: the selection is real, the pill is armed,
// and nothing looks selected. A decoration's backgroundColor replaces the
// cell's own instead of blending with it, identically in both renderers and in
// both buffers, so a diff row marks exactly as strongly as a plain one.
//
// Glyph colours are deliberately left alone: inside the band you can still read
// which lines were added and which were removed.
const MARK_BG = '#26639f';

const { getSelectionEndColumn, getSelectionEndRow } = require('./terminal-selection');

// changed(): a mark has come or gone.
function createTerminalMarks({ terminal, changed = () => {} }) {
  // Every mark painted, for the rows that are drawn from the buffer and not by
  // the terminal (terminal-dock.js, chrome-panel/panel.js): a decoration is only
  // in the terminal's own rows. A part goes with its marker.
  const parts = new Set(); // { marker, startCol, endCol }

  // One decoration per visual row, covering just the marked cells (same mechanism
  // as search highlights).
  function paintRow(row, startCol, endCol, { ruler = false } = {}) {
    const buffer = terminal.buffer.active;
    const marker = terminal.registerMarker(row - buffer.baseY - buffer.cursorY);
    if (!marker) return null;
    const drawn = { marker, startCol, endCol };
    parts.add(drawn);
    marker.onDispose(() => { parts.delete(drawn); changed(); });
    changed();
    const decoration = terminal.registerDecoration({
      marker,
      x: startCol,
      width: Math.max(1, endCol - startCol),
      layer: 'top',
      backgroundColor: MARK_BG,
      // A tick in the overview ruler, so the scrollbar maps where unsent work
      // sits in the scrollback even while its passage is off screen. First row
      // only — a selection spanning several rows is one comment, not several.
      ...(ruler
        ? { overviewRulerOptions: { color: 'rgba(138, 180, 248, 0.9)', position: 'right' } }
        : {}),
    });
    if (!decoration) {
      marker.dispose();
      return null;
    }
    // The decoration element carries no paint of its own now that the renderer
    // colours the cells — it stays only as something to hang the class on, and
    // must not sit between the mouse and the row it marks.
    decoration.onRender((element) => {
      element.classList.add('terminal-comment-mark');
      element.style.pointerEvents = 'none';
    });
    return { marker, decoration };
  }

  // The mark for a settled selection: the native selection is cleared when the
  // bubble opens, so this is what keeps "what am I commenting on" visible while
  // composing and on queued drafts.
  function highlight(range, { ruler = false } = {}) {
    if (!range) return null;
    const endRow = getSelectionEndRow(range);
    const painted = [];
    for (let row = range.start.row; row <= endRow; row++) {
      const startCol = row === range.start.row ? range.start.column : 0;
      const endCol = row === endRow ? getSelectionEndColumn(range, terminal.cols) : terminal.cols;
      const part = paintRow(row, startCol, endCol, { ruler: ruler && row === range.start.row });
      if (part) painted.push(part);
    }
    if (!painted.length) return null;
    return {
      row: () => painted[0].marker.line, // -1 once it is gone from the scrollback
      dispose() {
        for (const part of painted) {
          part.decoration.dispose();
          part.marker.dispose();
        }
      },
    };
  }

  return { parts, paintRow, highlight };
}

module.exports = { createTerminalMarks };
