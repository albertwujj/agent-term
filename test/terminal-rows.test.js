// Rows of the terminal's buffer as HTML (src/terminal-rows.js), on cells
// that answer as xterm's do.
//
// The margins beside the single column are drawn with it
// (src/terminal-dock.js). What matters of a row is that its characters stay
// on the grid and wear the colours the terminal gave them.

const { paletteOf, rowHtml, rowsHtml } = require('../src/terminal-rows');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

// A cell: its characters, how many cells wide, and what it wears. fg and bg
// are a palette number, '#rrggbb', or absent for the default.
function cellOf(spec) {
  const c = { chars: ' ', width: 1, ...spec };
  const mode = (v) => (v === undefined ? 'default' : typeof v === 'number' ? 'palette' : 'rgb');
  const value = (v) => (typeof v === 'string' ? parseInt(v.slice(1), 16) : v === undefined ? -1 : v);
  return {
    getChars: () => c.chars,
    getWidth: () => c.width,
    getFgColor: () => value(c.fg),
    getBgColor: () => value(c.bg),
    isFgRGB: () => mode(c.fg) === 'rgb',
    isFgPalette: () => mode(c.fg) === 'palette',
    isFgDefault: () => mode(c.fg) === 'default',
    isBgRGB: () => mode(c.bg) === 'rgb',
    isBgPalette: () => mode(c.bg) === 'palette',
    isBgDefault: () => mode(c.bg) === 'default',
    isBold: () => (c.bold ? 1 : 0),
    isItalic: () => (c.italic ? 1 : 0),
    isDim: () => (c.dim ? 1 : 0),
    isUnderline: () => (c.underline ? 1 : 0),
    isStrikethrough: () => (c.strike ? 1 : 0),
    isOverline: () => (c.overline ? 1 : 0),
    isInverse: () => (c.inverse ? 1 : 0),
    isInvisible: () => (c.invisible ? 1 : 0),
  };
}
// A line of `cols` cells from a list of specs (a string is plain text; a
// wide character takes its second cell too), padded with blanks.
function lineOf(parts, cols = 20) {
  const cells = [];
  for (const part of parts) {
    if (typeof part === 'string') for (const ch of part) cells.push(cellOf({ chars: ch }));
    else {
      cells.push(cellOf(part));
      if (part.width === 2) cells.push(cellOf({ chars: '', width: 0 }));
    }
  }
  while (cells.length < cols) cells.push(cellOf({}));
  return { length: cells.length, getCell: (x) => cells[x] };
}

const palette = paletteOf({ foreground: '#cccccc', background: '#0c0c0c', red: '#c50f1f', brightRed: '#e74856' });

// --- the colours a cell can name ---
check('a theme\'s colours are the palette\'s', palette.colors[1] === '#c50f1f' && palette.colors[9] === '#e74856');
check('what it leaves out is xterm\'s own', palette.colors[2] === '#4e9a06' && palette.colors[15] === '#eeeeec');
check('the cube and the greys follow', palette.colors.length === 256 && palette.colors[16] === '#000000'
  && palette.colors[196] === '#ff0000' && palette.colors[231] === '#ffffff' && palette.colors[232] === '#080808' && palette.colors[255] === '#eeeeee',
  [palette.colors.length, palette.colors[16], palette.colors[196], palette.colors[231], palette.colors[232], palette.colors[255]]);
check('with no theme there is still a pair to draw in', paletteOf().foreground === '#ffffff' && paletteOf().background === '#000000');

// --- a row ---
const html = (parts, cols) => rowHtml(lineOf(parts, cols), cols || 20, palette);
check('plain text is text', html(['ls -la']) === 'ls -la', html(['ls -la']));
check('with the blanks after it left off', html(['a  b   ']) === 'a  b', html(['a  b   ']));
check('and the blanks before it kept', html(['  x']) === '  x');
check('an empty row is empty', html([]) === '' && rowHtml(undefined, 20, palette) === '');
check('markup in the output is text', html(['<b>&']) === '&lt;b&gt;&amp;', html(['<b>&']));
check('a run of one colour is one span',
  html([{ chars: 'o', fg: 1 }, { chars: 'k', fg: 1 }, ' go']) === '<span style="color:#c50f1f;">ok</span> go',
  html([{ chars: 'o', fg: 1 }, { chars: 'k', fg: 1 }, ' go']));
check('bold draws a dark colour bright',
  html([{ chars: 'x', fg: 1, bold: true }]) === '<span style="color:#e74856;font-weight:bold;">x</span>', html([{ chars: 'x', fg: 1, bold: true }]));
check('and leaves a bright one be', html([{ chars: 'x', fg: 9, bold: true }]).includes('color:#e74856;'));
check('a colour given outright is that colour', html([{ chars: 'x', fg: '#0a0b0c', bg: '#102030' }]) === '<span style="color:#0a0b0c;background:#102030;">x</span>',
  html([{ chars: 'x', fg: '#0a0b0c', bg: '#102030' }]));
check('a 256-colour number is looked up', html([{ chars: 'x', bg: 196 }]) === '<span style="background:#ff0000;">x</span>');
check('inverse swaps the pair, the defaults included',
  html([{ chars: 'x', inverse: true }]) === '<span style="color:#0c0c0c;background:#cccccc;">x</span>', html([{ chars: 'x', inverse: true }]));
check('the rest of a look is carried',
  html([{ chars: 'x', italic: true, dim: true, underline: true, strike: true }]) === '<span style="font-style:italic;opacity:.5;text-decoration:underline line-through;">x</span>',
  html([{ chars: 'x', italic: true, dim: true, underline: true, strike: true }]));
check('a blank that wears a background is drawn', html(['a', { chars: ' ', bg: 4 }, { chars: ' ', bg: 4 }]) === 'a<span style="background:#3465a4;">  </span>',
  html(['a', { chars: ' ', bg: 4 }, { chars: ' ', bg: 4 }]));
check('a character past ASCII is held to its cell', html(['a', { chars: '─' }, 'b']) === 'a<span class="w1">─</span>b', html(['a', { chars: '─' }, 'b']));
check('with its look', html([{ chars: '●', fg: 2 }]) === '<span class="w1" style="color:#4e9a06;">●</span>');
check('a wide one to its two cells, and what follows stays on the grid',
  html(['a', { chars: '慧', width: 2 }, 'b']) === 'a<span class="w2">慧</span>b', html(['a', { chars: '慧', width: 2 }, 'b']));
check('a wide one at the row\'s end is kept', html([{ chars: '慧', width: 2 }], 2) === '<span class="w2">慧</span>', html([{ chars: '慧', width: 2 }], 2));
check('a cell of several code units is one box', html([{ chars: 'é' }]) === '<span class="w1">é</span>');
check('a row is cut at the grid\'s width', rowHtml(lineOf(['abcdefgh'], 8), 5, palette) === 'abcde');
check('the look of a run ends with it', html([{ chars: 'a', fg: 1 }, 'b', { chars: 'c', fg: 1 }])
  === '<span style="color:#c50f1f;">a</span>b<span style="color:#c50f1f;">c</span>', html([{ chars: 'a', fg: 1 }, 'b', { chars: 'c', fg: 1 }]));

// --- rows of a buffer ---
{
  const lines = ['zero', 'one', 'two', 'three'].map((text) => lineOf([text], 10));
  const terminal = { cols: 10, buffer: { active: { getLine: (y) => lines[y], getNullCell: () => undefined } } };
  const rows = rowsHtml(terminal, -2, 5, palette);
  check('rows before the buffer\'s first are empty', rows.length === 5 && rows[0] === '' && rows[1] === '' && rows[2] === 'zero' && rows[4] === 'two', rows);
  check('and so are rows past its last', rowsHtml(terminal, 3, 3, palette).join('|') === 'three||');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
