// Rows of the terminal's buffer as HTML, for showing rows the terminal
// itself is not showing: what has scrolled out of the window a view shows
// it through (src/terminal-dock.js).
//
// It reads the buffer through xterm's public API and draws what a reader
// needs of a row: its characters on the grid, their colours and weight. The
// terminal's own layers (the cursor, a selection, links, decorations) are
// not rows of the buffer and are not drawn; a search's matches, which the
// terminal shows as decorations, are given as marks and drawn as <mark>.

// xterm's own colours for what a theme leaves out.
const ANSI_NAMES = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
];
const ANSI_DEFAULTS = [
  '#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf',
  '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec',
];

const hex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

// The 256 colours a cell can name by number, and the two it has by default.
function paletteOf(theme = {}) {
  const colors = ANSI_NAMES.map((name, index) => theme[name] || ANSI_DEFAULTS[index]);
  const levels = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
  for (let i = 0; i < 216; i += 1) colors.push(hex(levels[Math.floor(i / 36)], levels[Math.floor(i / 6) % 6], levels[i % 6]));
  for (let i = 0; i < 24; i += 1) colors.push(hex(8 + i * 10, 8 + i * 10, 8 + i * 10));
  return { colors, foreground: theme.foreground || '#ffffff', background: theme.background || '#000000' };
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const escapeHtml = (text) => text.replace(/[&<>]/g, (ch) => ESCAPES[ch]);

function styleOf(cell, palette) {
  let fg = null;
  let bg = null;
  if (cell.isFgRGB()) fg = `#${cell.getFgColor().toString(16).padStart(6, '0')}`;
  else if (cell.isFgPalette()) {
    // Bold draws the eight dark colours bright, as the terminal does.
    const index = cell.getFgColor();
    fg = palette.colors[cell.isBold() && index < 8 ? index + 8 : index] || null;
  }
  if (cell.isBgRGB()) bg = `#${cell.getBgColor().toString(16).padStart(6, '0')}`;
  else if (cell.isBgPalette()) bg = palette.colors[cell.getBgColor()] || null;
  if (cell.isInverse()) [fg, bg] = [bg || palette.background, fg || palette.foreground];
  let css = '';
  if (fg) css += `color:${fg};`;
  if (bg) css += `background:${bg};`;
  if (cell.isBold()) css += 'font-weight:bold;';
  if (cell.isItalic()) css += 'font-style:italic;';
  if (cell.isDim()) css += 'opacity:.5;';
  if (cell.isInvisible()) css += 'visibility:hidden;';
  const lines = [];
  if (cell.isUnderline()) lines.push('underline');
  if (cell.isStrikethrough()) lines.push('line-through');
  if (cell.isOverline()) lines.push('overline');
  if (lines.length) css += `text-decoration:${lines.join(' ')};`;
  return css;
}

// A cell with nothing to draw: a blank in the default colours.
function isBlank(cell) {
  const chars = cell.getChars();
  return (!chars || chars === ' ') && cell.isBgDefault() && !cell.isInverse() && !cell.isUnderline();
}

// One row. `line` is the buffer's (IBufferLine), `scratch` a cell to read
// into. Plain text of one look is one run; a character that may not be one
// cell wide in the font (anything past ASCII, anything two cells wide) gets
// a box of its cells' width (.w1, .w2), so what follows it stays on the
// grid whatever font draws it. marks: [{ start, end, cls }], runs of cells
// to pick out (a search's matches, a link under the pointer), each drawn
// as a <mark> of its class; where two overlap the cells have both classes.
function rowHtml(line, cols, palette, scratch, marks) {
  if (!line) return '';
  let end = Math.min(cols, line.length);
  for (; end > 0; end -= 1) {
    const cell = line.getCell(end - 1, scratch);
    if (cell && cell.getWidth() && !isBlank(cell)) break;
  }
  let html = '';
  let run = '';
  let runStyle = '';
  const flush = () => {
    if (!run) return;
    html += runStyle ? `<span style="${runStyle}">${escapeHtml(run)}</span>` : escapeHtml(run);
    run = '';
  };
  let marked = ''; // the classes of the mark the cells being written are in
  const classAt = (x) => {
    let cls = '';
    for (const mark of marks) if (mark.start <= x && x < mark.end) cls += (cls ? ' ' : '') + mark.cls;
    return cls;
  };
  if (marks && marks.length) {
    // A mark may run over blanks at the row's end, which are drawn for it.
    end = Math.max(end, Math.min(cols, line.length, Math.max(...marks.map((mark) => mark.end))));
  }
  for (let x = 0; x < end; x += 1) {
    const cell = line.getCell(x, scratch);
    if (!cell) break;
    const width = cell.getWidth();
    if (!width) continue; // the second half of a wide character
    if (marks && marks.length) {
      const cls = classAt(x);
      if (cls !== marked) {
        flush();
        if (marked) html += '</mark>';
        if (cls) html += `<mark class="${cls}">`;
        marked = cls;
      }
    }
    const chars = cell.getChars() || ' ';
    const style = styleOf(cell, palette);
    if (width === 1 && chars.length === 1 && chars.charCodeAt(0) < 0x7f) {
      if (style !== runStyle) { flush(); runStyle = style; }
      run += chars;
    } else {
      flush();
      html += `<span class="w${width}"${style ? ` style="${style}"` : ''}>${escapeHtml(chars)}</span>`;
    }
  }
  flush();
  if (marked) html += '</mark>';
  return html;
}

// `count` rows from buffer row `from` (rows before the buffer's first are
// empty), each as rowHtml gives it. marks: a Map from a buffer row to that
// row's marks.
function rowsHtml(terminal, from, count, palette, scratch, marks) {
  const buffer = terminal.buffer.active;
  const cell = scratch || (buffer.getNullCell ? buffer.getNullCell() : undefined);
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const y = from + i;
    rows.push(y >= 0 ? rowHtml(buffer.getLine(y), terminal.cols, palette, cell, marks ? marks.get(y) : null) : '');
  }
  return rows;
}

module.exports = { paletteOf, rowHtml, rowsHtml };
