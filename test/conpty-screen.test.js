// Windows: no line is lost, and none is there twice, when ConPTY prints its
// screen again after a change of size (src/conpty-screen.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/xterm');
const { keepConptyScreen } = require('../src/conpty-screen');

const make = (cols, rows, scrollback) => new Terminal({ cols, rows, scrollback, allowProposedApi: true });
const write = (terminal, data) => new Promise((resolve) => terminal.write(data, resolve));
function linesOf(terminal) {
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let y = 0; y < buffer.length; y += 1) {
    const line = buffer.getLine(y);
    const next = buffer.getLine(y + 1);
    const text = line.translateToString(!(next && next.isWrapped));
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text);
  }
  return lines.map((text) => text.trimEnd()).filter(Boolean);
}

// Recorded on Windows (build 26200): 40 lines in a shell, narrowed and widened.
test('what Windows printed for a narrower and a wider terminal goes over the same lines', async () => {
  const terminal = make(119, 28, 1000);
  keepConptyScreen(terminal);
  for (const { type, to, data } of require('./fixtures/conpty-resize.json')) {
    if (type === 'resize') terminal.resize(...to); else await write(terminal, data);
  }
  const numbers = linesOf(terminal).map((line) => (line.match(/^job (\d+) waits .* moment ok$/) || [])[1]).filter(Boolean).map(Number);
  assert.deepEqual(numbers, Array.from({ length: 40 }, (_, i) => 101 + i));
});

// Recorded there too: 200 numbers in a shell with a prompt of 60 characters, which
// a narrower terminal wraps.
test('a prompt that wraps at the new width takes no line with it', async () => {
  const terminal = make(186, 47, 1000);
  keepConptyScreen(terminal);
  for (const { type, to, data } of require('./fixtures/conpty-prompt.json')) {
    if (type === 'resize') terminal.resize(...to); else await write(terminal, data);
  }
  const numbers = linesOf(terminal).filter((line) => /^\d+$/.test(line)).map(Number);
  assert.deepEqual(numbers, Array.from({ length: 200 }, (_, i) => i + 1));
});

// ConPTY, as the recordings show it: a screen of lines with no scrollback, the
// cursor at the end of the last. A line whose first rows went off the top is
// what is left of it. At a resize it prints all of them again.
function conptyFor(cols, rows) {
  let lines = [''];
  const cells = (ch) => (ch >= '\u4e00' && ch <= '\u9fff' ? 2 : 1);
  function rowsOf(line) {
    const out = [''];
    let at = 0;
    for (const ch of line) {
      if (at + cells(ch) > cols) { out.push(''); at = 0; }
      out[out.length - 1] += ch;
      at += cells(ch);
    }
    return out;
  }
  function settle() {
    const all = lines.map(rowsOf);
    let over = all.reduce((sum, line) => sum + line.length, 0) - rows;
    while (over > 0) {
      const gone = Math.min(over, all[0].length);
      over -= gone;
      all[0].splice(0, gone);
      if (!all[0].length) all.shift();
    }
    lines = all.map((line) => line.join(''));
    return all;
  }
  return {
    print(text) {
      const [first, ...more] = text.split('\r\n');
      lines[lines.length - 1] += first;
      lines.push(...more);
      settle();
    },
    // As a shell prints its prompt again: from its first row on.
    clearLine() {
      const up = rowsOf(lines[lines.length - 1]).length - 1;
      lines[lines.length - 1] = '';
      return `\r${up ? `\x1b[${up}A` : ''}\x1b[J`;
    },
    resize(toCols, toRows) {
      [cols, rows] = [toCols, toRows];
      const all = settle();
      const used = all.reduce((sum, line) => sum + line.length, 0);
      const blank = '\r\n\x1b[K'.repeat(rows - used);
      const last = all[all.length - 1].at(-1);
      return `\x1b[?25l\x1b[H${lines.join('\x1b[K\r\n')}\x1b[K${blank}\x1b[${used};${last.length + 1}H\x1b[?25h`;
    },
  };
}
// The same numbers each run.
function random(seed) {
  let state = seed;
  return (from, to) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return from + Math.floor((state / 2147483648) * (to - from + 1));
  };
}

for (const [name, lineOf] of [
  ['lines of many lengths', (n, pick) => `<${n}>${' word'.repeat(pick(0, 45))}</${n}>`],
  ['lines with wide characters', (n, pick) => `<${n}>${'漢字 x'.repeat(pick(0, 30))}</${n}>`],
  ['the same line over and over', () => 'the worker waits for a job from the queue, and there is none so far'],
]) {
  test(`no change of size loses or repeats a line: ${name}`, async () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const pick = random(seed);
      const size = () => [pick(30, 140), pick(12, 40)];
      const start = size();
      const terminal = make(...start, 5000);
      const conpty = conptyFor(...start);
      keepConptyScreen(terminal);
      const said = [];
      const print = async (data) => { conpty.print(data); await write(terminal, data); };
      for (let step = 0; step < 12; step += 1) {
        const more = Array.from({ length: pick(0, 30) }, (_, i) => lineOf(said.length + i, pick));
        said.push(...more);
        await print([...more, `${'~'.repeat(pick(0, 1) * pick(20, 200))}$ `].join('\r\n'));
        const to = size();
        terminal.resize(...to);
        await write(terminal, conpty.resize(...to));
        assert.equal(terminal.buffer.active.length, terminal.buffer.active.baseY + terminal.rows);
        await write(terminal, conpty.clearLine());
      }
      const text = linesOf(terminal).join('').replace(/\s/g, '');
      const all = said.join('').replace(/\s/g, '');
      assert.equal(text, all, `seed ${seed}`);
    }
  });
}

test('rows that are read stay where they are, and marks stay on their lines', async () => {
  const terminal = make(100, 20, 1000);
  keepConptyScreen(terminal);
  await write(terminal, Array.from({ length: 60 }, (_, i) => `line ${i} ${'of some length '.repeat(6)}`).join('\r\n'));
  const row = 30;
  const { baseY, cursorY } = terminal.buffer.active;
  const marker = terminal.registerMarker(row - baseY - cursorY);
  terminal.scrollToLine(5);
  terminal.resize(40, 20);
  terminal.resize(100, 20);
  assert.match(terminal.buffer.active.getLine(marker.line).translateToString(true), /^line 30 /);
  assert.ok(terminal.buffer.active.viewportY < terminal.buffer.active.baseY, 'not taken to the end');
});

test('with a CLI that prints its own screen, the terminal is left to xterm', async () => {
  const [one, other] = [make(100, 20, 1000), make(100, 20, 1000)];
  keepConptyScreen(one, () => false);
  for (const terminal of [one, other]) {
    await write(terminal, Array.from({ length: 60 }, (_, i) => `line ${i} ${'of some length '.repeat(6)}`).join('\r\n'));
    terminal.resize(40, 20);
    terminal.resize(100, 20);
  }
  assert.equal(one.buffer.active.baseY, other.buffer.active.baseY);
});
