// The terminal's look, for the window's terminal and the Chrome panel's
// (src/chrome-panel/panel.js), which shows the same one.

const TERMINAL_FONT = '"Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "Courier New", monospace';

const TERMINAL_THEME = {
  background: '#0c0c0c',
  foreground: '#cccccc',
  cursor: '#cccccc',
  cursorAccent: '#0c0c0c',
  scrollbarSliderBackground: 'rgba(255, 255, 255, 0.3)',
  scrollbarSliderHoverBackground: 'rgba(255, 255, 255, 0.4)',
  scrollbarSliderActiveBackground: 'rgba(255, 255, 255, 0.5)',
  // Matches TERMINAL_MARK_BG. xterm paints this the instant the selection
  // changes and our own mark lands on the next frame, so the handover is
  // invisible; it also fills the empty cells past the end of a row's text,
  // which the DOM renderer builds no element for and a decoration therefore
  // cannot reach. Inactive matches too — a selection does not dim just
  // because focus moved to the composer that is commenting on it.
  selectionBackground: '#26639f',
  selectionInactiveBackground: '#26639f',
  black: '#0c0c0c',
  red: '#c50f1f',
  green: '#13a10e',
  yellow: '#c19c00',
  blue: '#0037da',
  magenta: '#881798',
  cyan: '#3a96dd',
  white: '#cccccc',
  brightBlack: '#767676',
  brightRed: '#e74856',
  brightGreen: '#16c60c',
  brightYellow: '#f9f1a5',
  brightBlue: '#3b78ff',
  brightMagenta: '#b4009e',
  brightCyan: '#61d6d6',
  brightWhite: '#f2f2f2',
};

// Beside a light page the terminal is light: its surface turned over, by a
// filter, so every colour a CLI names keeps its hue and trades light for dark,
// the ones it gives as numbers too. The wash goes over that, multiplied, and
// brings the neutral near-white to a cool one, a step under the page.
const TURNED = 'invert(1) hue-rotate(180deg) brightness(1.03)';
const TURNED_WASH = '#f4f8fe';

module.exports = { TERMINAL_FONT, TERMINAL_THEME, TURNED, TURNED_WASH };
