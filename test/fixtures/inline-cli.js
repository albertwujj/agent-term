// Draws the way an inline CLI does (Claude Code's default renderer): lines are
// printed and scroll away, and a prompt box under them is erased and drawn
// again with each, for the width the terminal has. A change of width has it
// clear the screen and print what was on it again. Numbers its lines, and
// writes what it is typed to the file it is given.
const fs = require('fs');
const [, , typedFile, everyMs = '25'] = process.argv;
let n = 0;
let printing = true;
let boxRows = 0;
let typed = '';
let width = process.stdout.columns;
const said = []; // { text, cells }
const cols = () => process.stdout.columns || 80;
const erase = () => (boxRows ? `\x1b[${boxRows - 1}A\r\x1b[J` : '');
function box() {
  const line = '─'.repeat(cols());
  boxRows = 4;
  return `\x1b[2m${line}\x1b[0m\r\n> ${typed.slice(-(cols() - 4))}\r\n\x1b[2m${line}\x1b[0m\r\n  ${cols()} columns`;
}
const draw = (text = '') => process.stdout.write(`\x1b[?2026h\x1b[?25l${erase()}${text}${box()}\x1b[?2026l`);
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  if (data === '\x03') { process.stdout.write('\x1b[?25h\r\n'); process.exit(0); }
  fs.appendFileSync(typedFile, data);
  for (const key of data) {
    if (key === '!') printing = false;
    else if (key === '@') printing = true;
    else if (key >= ' ' && key !== '\x7f') typed += key;
  }
  draw();
});
process.stdout.on('resize', () => {
  const rows = process.stdout.rows;
  // From the line at the top of the screen, at the old width or the new one,
  // whichever is earlier: a wider terminal has brought lines back down onto
  // the screen that is about to be cleared.
  const topAt = (wide) => {
    let from = said.length;
    for (let used = 4; from > 0 && used < rows; from -= 1) used += Math.ceil(said[from - 1].cells / wide);
    return from;
  };
  const from = Math.min(topAt(width), topAt(cols()));
  width = cols();
  boxRows = 0;
  const again = said.slice(from).map((line) => line.text).join('');
  process.stdout.write(`\x1b[?25l\x1b[H${'\x1b[2K\x1b[1B'.repeat(rows)}\x1b[H${again}${box()}`);
});
process.stdout.write('\x1b[c\x1b[6n'); // asked of the terminal, answered once
draw();
setInterval(() => {
  if (!printing) return;
  n += 1;
  const long = n % 5 === 0 ? ' a longer line that wraps in a narrow terminal and fits in a wide one, as an answer does' : '';
  const text = `\x1b[3${1 + (n % 6)}mL${String(n).padStart(5, '0')}\x1b[0m 漢字 ✻${long}\r\n`;
  said.push({ text, cells: 13 + long.length });
  draw(text);
}, Number(everyMs));
