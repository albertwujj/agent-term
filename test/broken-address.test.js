// The rows are what Claude Code 2.1 and Codex 0.179 printed on 2026-12-23, and
// Codex 0.180 on 2026-12-26.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/xterm');
const { analyzeRendererWrappedTarget, rendererWrappedTargetsAt } = require('../src/viewer-history');
const { markedUri } = require('../src/marked-links');
const { keepWraps } = require('../src/kept-wraps');
const { printedCols, putWidths, watchWidths, widthsIn } = require('../src/printed-widths');
const { createRegrid } = require('../src/regrid');

const FOO = 'https://gerrit.example.com/c/platform/build/+/123456/7/src/main/java/com/example/platform/service/implementation/Foo.java';

async function printed(cols, rows) {
  const terminal = new Terminal({ cols, rows: 20, allowProposedApi: true });
  await new Promise((resolve) => terminal.write(rows.join('\r\n'), resolve));
  return terminal.buffer.active;
}
const at = (buffer, row) => rendererWrappedTargetsAt(buffer, row).map(({ entry }) => `${entry.kind}:${entry.key}`);

const BROKEN = {
  'the prompt being written in Claude Code, two cells short': [44, 'https://gerrit.example.com/c/platform/build/+/123456', [
    '❯ https://gerrit.example.com/c/platform/bu  ', '  ild/+/123456                              ']],
  'a longer one there': [44, FOO, [
    '❯ https://gerrit.example.com/c/platform/bu  ', '  ild/+/123456/7/src/main/java/com/example  ',
    '  /platform/service/implementation/Foo.jav  ', '  a                                         ']],
  'one there after other words': [44, 'https://gerrit.example.com/c/platform/build/+/123456', [
    '❯ please review https://gerrit.example.com  ', '  /c/platform/build/+/123456 and say        ']],
  'a message in Claude Code, a cell short of the end': [44, FOO, [
    '  https://gerrit.example.com/c/platform/bui ', '  ld/+/123456/7/src/main/java/com/example/p ',
    '  latform/service/implementation/Foo.java   ', '  for you']],
  'a message in Claude Code, from the middle of a row': [100, FOO, [
    '❯ Use no tools. Reply with these three lines, exactly: "Posted at https://gerrit.example.com/c/plat ',
    '  form/build/+/123456/7/src/main/java/com/example/platform/service/implementation/Foo.java for      ']],
  'a code block in Claude Code': [44, FOO, [
    '  https://gerrit.example.com/c/platform/buil', '  d/+/123456/7/src/main/java/com/example/pla', '  tform/service/implementation/Foo.java']],
  'a code block in Codex, broken after slashes': [44, FOO, [
    '  https://gerrit.example.com/c/platform/', '  build/+/123456/7/src/main/java/com/', '  example/platform/service/implementation/', '  Foo.java']],
  'a wide code block in Codex': [100, FOO, [
    '  https://gerrit.example.com/c/platform/build/+/123456/7/src/main/java/com/example/platform/service/', '  implementation/Foo.java']],
  'a code block in Codex 0.180, broken after a question mark': [46, 'https://example.com/search/results?query=terminal&tab=comments&page=12&sort=updated_at&direction=descending#result-44', [
    '  https://example.com/search/results?', '  query=terminal&tab=comments&page=12&sort=upd', '  ated_at&direction=descending#result-44']],
  'and early, since it keeps a slash and a digit together': [46, 'https://ci.example.com/job/build_and_test/1234567/artifact/reports/test-results/index.html?tab=failures', [
    '  https://ci.example.com/job/', '  build_and_test/1234567/artifact/reports/', '  test-results/index.html?tab=failures']],
  'with a line of its own kind below, after rows of two lengths': [66, FOO, [
    '  GET https://gerrit.example.com/c/platform/build/+/123456/7/src/', '  main/java/com/example/platform/service/implementation/Foo.java', '  GET one']],
  'the prompt being written in Codex': [44, 'https://gerrit.example.com/c/platform/plat/1', [
    '› https://gerrit.example.com/c/platform/    ', '  plat/1                                    ']],
  'a box': [44, 'https://gerrit.example.com/c/platform/build/+/123456', [
    '│ https://gerrit.example.com/c/platform/b │', '│ uild/+/123456                           │']],
  'a last piece that is a word, too long for one row': [44, 'https://gerrit.example.com/c/some/long/platform', [
    '  https://gerrit.example.com/c/some/long/pla', '  tform is it']],
  'a last piece that is a word, by itself': [44, 'https://gerrit.example.com/c/platform/build', [
    '  https://gerrit.example.com/c/platform/', '  build']],
  // The same rows as 'https://example.com/?tab=comments' and 'please' under it.
  'a word by itself under an address that fills its row is taken for its end': [35, 'https://example.com/?tab=commentsplease', [
    '  https://example.com/?tab=comments', '  please']],
  'the full stop after it is not its own': [44, 'https://gerrit.example.com/c/platform/build/+/123456', [
    '  https://gerrit.example.com/c/platform/buil', '  d/+/123456. Then']],
};
for (const [name, [cols, uri, rows]] of Object.entries(BROKEN)) {
  test(`whole again: ${name}`, async () => {
    const buffer = await printed(cols, ['before', ...rows]);
    const found = analyzeRendererWrappedTarget(buffer, 1);
    assert.equal(found && found.entry.key, uri);
    assert.equal(found.segments.map(({ text }) => text).join(''), uri);
    for (const { row, start, end, text } of found.segments) {
      assert.equal(buffer.getLine(row).translateToString().slice(start, end), text);
      assert.deepEqual(at(buffer, row), [`url:${uri}`], `from row ${row}`);
    }
  });
}

const WHOLE = {
  'prose after a row with room': [44, ['  See https://example.com/a/page', '  which/has the rest']],
  'prose that did not fit after a slash': [44, ['  See https://docs.example.com/guide/', '  implementation notes for it']],
  'prose after one that ends with the row': [44, ['  All of it is on https://example.com/a/page', '  then come back']],
  'a sentence that ends with the row': [44, ['  https://example.com/a/long/page/of/words.', '  Then come back']],
  'a question that ends with one': [44, ['  Did you see https://example.com/a/page?', '  documentation/setup.md says so too']],
  'a list of addresses': [44, ['  https://gerrit.example.com/c/platform/buil', '  https://gerrit.example.com/c/platform/buil']],
  'a numbered list': [44, ['  https://gerrit.example.com/c/platform/buil', '  2. The next one']],
  'a line that starts at the edge': [44, ['  https://gerrit.example.com/c/platform/buil', 'src/main/Foo.java']],
  'nothing below': [44, ['  https://gerrit.example.com/c/platform/buil']],
};
for (const [name, [cols, rows]] of Object.entries(WHOLE)) {
  test(`left alone: ${name}`, async () => {
    const buffer = await printed(cols, rows);
    for (let row = 0; row < rows.length; row += 1) assert.deepEqual(at(buffer, row), []);
  });
}

// A CLI's marks say which rows are one address: Claude Code gives them all one
// id, Codex none. Measured 2026-12-24 with 2.1 and 0.179.
const mark = (uri, text, id = '') => `\x1b]8;${id && `id=${id}`};${uri}\x07${text}\x1b]8;;\x07`;
const [SHORT, LONG] = ['https://gerrit.example.com/c/build/+/101', 'https://gerrit.example.com/c/platform/build/+/123456/7'];
const [ONE, TWO] = ['https://gerrit.example.com/c/platform/buil', 'd/+/123456/7'];
const MARKED = {
  'a file name below a marked address': [[`  ${mark(SHORT, SHORT, 'a')}`, '  docs/setup.md'], [[], []]],
  'after a wide character': [[`漢${mark(SHORT, SHORT, 'a')}`, '  docs/setup.md'], [[], []]],
  'a marked file below one': [[`  ${mark(SHORT, SHORT, 'a')}`, `  ${mark('file:///w/docs/setup.md', 'docs/setup.md', 'b')}`], [[], []]],
  'one address marked with an id on both of its rows': [[`  ${mark(LONG, ONE, 'a')}`, `  ${mark(LONG, TWO, 'a')}`, '  docs/setup.md'], [[`url:${LONG}`], [`url:${LONG}`], []]],
  'and without one': [[`  ${mark(LONG, ONE)}`, `  ${mark(LONG, TWO)}`], [[`url:${LONG}`], [`url:${LONG}`]]],
  'one that is not marked': [[`  ${ONE}`, `  ${TWO}`], [[`url:${LONG}`], [`url:${LONG}`]]],
};
for (const [name, [rows, wanted]] of Object.entries(MARKED)) {
  test(`marked: ${name}`, async () => {
    const terminal = new Terminal({ cols: 44, rows: 20, allowProposedApi: true });
    await new Promise((resolve) => terminal.write(rows.join('\r\n'), resolve));
    const { active } = terminal.buffer;
    wanted.forEach((keys, row) => assert.deepEqual(
      rendererWrappedTargetsAt(active, row, { uriAt: (y, x) => markedUri(terminal, y, x) }).map(({ entry }) => `${entry.kind}:${entry.key}`), keys, `row ${row}`,
    ));
  });
}

// The rows stay as they were printed when the terminal gets another width.
const write = (terminal, data) => new Promise((resolve) => terminal.write(data, resolve));
const make = (cols, scrollback = 1000) => new Terminal({ cols, rows: 20, scrollback, allowProposedApi: true });
const whole = (terminal, row) => rendererWrappedTargetsAt(terminal.buffer.active, row, { colsAt: (y) => printedCols(terminal, y) }).map(({ entry }) => entry.key);
const rowOf = (terminal, text) => {
  const { active } = terminal.buffer;
  for (let row = 0; row < active.length; row += 1) if (active.getLine(row).translateToString(true).includes(text)) return row;
  throw new Error(`no row has ${text}`);
};
const PAGE = 'https://github.com/albertwujj/agent-term/security/dependabot';
const SENT = [
  '❯ Web page https://github.com/albertwujj/a ', '  gent-term/security/dependabot            ',
  '  "Dependabot alerts ·                     ', '  albertwujj/agent-term":handle it.        '];
const found = (terminal, uri, pieces, when) => {
  for (const piece of pieces) assert.deepEqual(whole(terminal, rowOf(terminal, piece)), [uri], `${piece} ${when}`);
};

test('an address broken in the Chrome panel is whole in the window, each time it is back', async () => {
  const terminal = make(43);
  createRegrid({ terminal });
  await write(terminal, [...SENT, '', '● Done.', ''].join('\r\n'));
  for (const cols of [43, 165, 43, 165, 60, 100]) {
    terminal.resize(cols, 20);
    found(terminal, PAGE, ['Web page', 'gent-term/security'], `at ${cols}`);
  }
});

test('one broken in the window is whole in the narrower panel, over rows of two kinds', async () => {
  const rows = [`  ${FOO.slice(0, 98)}`, `  ${FOO.slice(98)} for you`, ''];
  const terminal = make(100);
  createRegrid({ terminal });
  await write(terminal, rows.join('\r\n'));
  for (const cols of [100, 43, 71, 165]) {
    terminal.resize(cols, 20);
    found(terminal, FOO, ['https://gerrit', FOO.slice(98, 110)], `at ${cols}`);
  }
});

test('wide characters before one are two cells each', async () => {
  const terminal = make(43);
  createRegrid({ terminal });
  await write(terminal, ['❯ 请看这个网页 https://github.com/albertwuj ', '  j/agent-term/security/dependabot         ', ''].join('\r\n'));
  terminal.resize(165, 20);
  found(terminal, PAGE, ['https://', 'j/agent-term/security'], 'at 165');
});

test('a row that had room is no broken one at another width', async () => {
  const terminal = make(60);
  createRegrid({ terminal });
  await write(terminal, ['  See https://example.com/a/longer/page.html', '  docs/setup.md', ''].join('\r\n'));
  for (const cols of [44, 60, 45, 88, 165]) {
    terminal.resize(cols, 20);
    assert.deepEqual(whole(terminal, 0), [], `at ${cols}`);
  }
});

test('rows printed again have the width there is, with a full scrollback too', async () => {
  for (const scrollback of [1000, 5]) for (const conpty of [false, true]) {
    const terminal = make(43, scrollback);
    createRegrid({ terminal, conpty });
    await write(terminal, Array.from({ length: 40 }, (_, i) => `row ${i}\r\n`).join(''));
    terminal.resize(100, 20);
    // In 43 columns there would be no room after it.
    const rows = ['  See https://example.com/a/page/of/words/x', '  docs/setup.md'];
    await write(terminal, `\x1b[H\x1b[2J${rows.join('\r\n')}`);
    assert.deepEqual(whole(terminal, rowOf(terminal, 'See https')), [], 'from the first row');
    await write(terminal, `${'\r\n'.repeat(30)}${rows.join('\r\n')}\r\n`);
    const { active } = terminal.buffer;
    for (let row = 0; row < active.length; row += 1) assert.deepEqual(whole(terminal, row), [], `below, ${scrollback} rows kept`);
  }
});

test('nor is it lost where the rows of a wider terminal are put back', async () => {
  const words = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
  const said = (cols) => [...Array.from({ length: 30 }, (_, i) => `said before, ${i}`),
    ...words.match(new RegExp(`.{1,${cols - 1}}(?: |$)`, 'g')).map((row) => row.trimEnd())];
  const terminal = make(100);
  const regrid = createRegrid({ terminal });
  const print = async (rows) => { await write(terminal, `${rows.join('\r\n')}\r\n`); regrid.heard(); };
  await print(said(100));
  terminal.resize(43, 20);
  await print(SENT);
  terminal.resize(100, 20);
  terminal.resize(43, 20);
  // The CLI prints its last rows again, and once the old copy is out it goes on.
  await write(terminal, '\x1b[H\x1b[2J');
  await print([...said(43), ...SENT].slice(-19));
  await new Promise((resolve) => setTimeout(resolve, 400));
  await print(Array(40).fill('more'));
  terminal.resize(100, 20);
  assert.equal(terminal.buffer.active.getLine(rowOf(terminal, 'word0 ')).translateToString(true), said(100)[30], 'they are back');
  found(terminal, PAGE, ['Web page', 'gent-term/security'], 'after them');
});

// As ConPTY prints its screen after a change of size (fixtures/conpty-resize.json): each
// line from the first on, and the rest of the rows blank. It has no scrollback to fill a
// wider screen from, so they come out higher than xterm has them.
const OVER_ROWS = `${FOO}/and/more/of/it/that/takes/another/row/of/a/w`;
const brokenFor = (cols) => OVER_ROWS.match(new RegExp(`.{1,${cols - 4}}`, 'g')).map((row, i) => (i ? '  ' : '> ') + row);
function conptyPrint(lines, cols, { shown = true } = {}) {
  const rowsOf = (line) => Math.max(1, Math.ceil(line.length / Math.min(cols, 44)));
  let [from, used] = [lines.length, 0];
  while (from > 0 && used + rowsOf(lines[from - 1]) <= 20) used += rowsOf(lines[from -= 1]);
  const its = lines.slice(from);
  const rows = its.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / cols)), 0);
  return `\x1b[?25l\x1b[H${its.join('\x1b[K\r\n')}\x1b[K${'\r\n\x1b[K'.repeat(20 - rows)}\x1b[${rows};3H${shown ? '\x1b[?25h' : ''}`;
}
const starts = (terminal, text) => {
  const { active } = terminal.buffer;
  return Array.from({ length: active.length }, (_, row) => row)
    .filter((row) => !active.getLine(row).isWrapped && active.getLine(row).translateToString(true).startsWith(text));
};
const isWhole = (terminal, rows, when) => {
  for (const row of rows) {
    const at = starts(terminal, row.slice(0, 30));
    assert.ok(at.length, `${row} is there ${when}`);
    for (const one of at) assert.deepEqual(whole(terminal, one), [OVER_ROWS], `${row} ${when}`);
  }
};

test('an address is whole after ConPTY has printed its screen again', async () => {
  for (const before of [2, 60]) for (const shown of [true, false]) for (const widths of [[44, 119, 44, 119], [119, 44, 119], [60, 100, 150]]) {
    const terminal = make(widths[0]);
    createRegrid({ terminal, conpty: true });
    const rows = brokenFor(widths[0]);
    const lines = [...Array.from({ length: before }, (_, i) => `said ${i}${' word'.repeat(i % 9)}`), ...rows, '$ '];
    await write(terminal, lines.join('\r\n'));
    for (const cols of widths.slice(1)) {
      terminal.resize(cols, 20);
      await write(terminal, conptyPrint(lines, cols, { shown }));
      isWhole(terminal, rows, `at ${cols} of ${widths}, after ${before} lines, cursor ${shown ? 'shown' : 'hidden'}`);
    }
    // A change of height alone has it printed again too, at the same width.
    await write(terminal, conptyPrint(lines, terminal.cols, { shown }));
    isWhole(terminal, rows, `printed once more at ${terminal.cols}`);
  }
});

test('also at the top of its screen, or below what is left of a line there', async () => {
  for (const top of [[], ['of a long line']]) {
    const terminal = make(44);
    createRegrid({ terminal, conpty: true });
    const rows = brokenFor(44);
    const lines = [...Array.from({ length: 40 }, (_, i) => `said ${i}`), `the first rows ${'of a long line '.repeat(8)}`.trim(), ...rows, '$ '];
    await write(terminal, lines.join('\r\n'));
    terminal.resize(119, 20);
    await write(terminal, conptyPrint([...top, ...rows, '$ '], 119));
    isWhole(terminal, rows, `below ${top.length} rows`);
  }
});

test('and after the CLI has then broken it for the new width, with a last piece like the old one', async () => {
  const [narrow, wide] = [brokenFor(44), brokenFor(84)];
  assert.equal(narrow.at(-1), wide.at(-1));
  for (const shown of [true, false]) {
    const terminal = make(44);
    createRegrid({ terminal, conpty: true });
    const said = ['said before', 'and this'];
    await write(terminal, [...said, ...narrow, '$ '].join('\r\n'));
    terminal.resize(84, 20);
    await write(terminal, conptyPrint([...said, ...narrow, '$ '], 84, { shown }));
    await write(terminal, conptyPrint([...said, ...wide, '$ '], 84, { shown }));
    isWhole(terminal, wide, `cursor ${shown ? 'shown' : 'hidden'}`);
  }
});

test('a copy of the terminal knows the widths as well', async () => {
  const { SerializeAddon } = require('@xterm/addon-serialize');
  const from = make(165);
  createRegrid({ terminal: from });
  await write(from, `${'before\r\n'.repeat(30)}  ${FOO}${FOO.slice(-43)}\r\n`);
  from.resize(43, 20);
  await write(from, `${SENT.join('\r\n')}\r\n`);
  from.resize(100, 20);
  await write(from, 'after\r\n'.repeat(30));
  const serializer = new SerializeAddon();
  from.loadAddon(serializer);
  const to = make(100);
  watchWidths(to);
  await write(to, `\x1bc${serializer.serialize({ scrollback: 1000 })}`);
  putWidths(to, JSON.parse(JSON.stringify(widthsIn(from, 1000))));
  const widthsOf = (terminal) => Array.from({ length: terminal.buffer.active.length }, (_, row) => (
    terminal.buffer.active.getLine(row).isWrapped ? 'on' : printedCols(terminal, row)));
  assert.deepEqual(widthsOf(to), widthsOf(from));
  assert.deepEqual([...new Set(widthsOf(from))], [165, 'on', 43, null]);
  found(to, PAGE, ['Web page', 'gent-term/security'], 'in the copy');
});

// What zsh 5.9 writes for a command typed in 43 columns (2026-12-29).
const TYPED = [
  'user@Computers-Mac-mini agent-term % claude', " \r\x1b[K \r --prefill 'Web page https://github.com/alb",
  ' \r\x1b[Ke\rertwujj/agent-term/security/dependabot "Dep', ' \r\x1b[Ke\rendabot alerts · albertwujj/agent-term":\''].join('');
test('a command that zsh shows over rows is one line', async () => {
  const terminal = make(43);
  createRegrid({ terminal });
  keepWraps(terminal);
  await write(terminal, TYPED);
  const { active } = terminal.buffer;
  assert.deepEqual([0, 1, 2, 3].map((row) => active.getLine(row).isWrapped), [false, true, true, true]);
  await write(terminal, '\r\r\n● Done.');
  terminal.resize(200, 20);
  assert.equal(active.getLine(0).translateToString(true), `user@Computers-Mac-mini agent-term % claude --prefill 'Web page ${PAGE} "Dependabot alerts · albertwujj/agent-term":'`);
});

test('and a row that is cleared to be another line is one', async () => {
  const wraps = async (data) => {
    const terminal = make(20);
    keepWraps(terminal);
    await write(terminal, `${'a'.repeat(20)}${data}`);
    const line = terminal.buffer.active.getLine(1);
    return [line.isWrapped, line.translateToString(true)];
  };
  assert.deepEqual(await wraps(' \r\x1b[K'), [true, '']); // zsh's, at the end of a command that fills its rows
  assert.deepEqual(await wraps('bc\r\x1b[Know'), [false, 'now']); // it has text
  assert.deepEqual(await wraps('bc\r  \x1b[2K\rnow'), [false, 'now']); // cleared whole
  assert.deepEqual(await wraps('bc\r  \r\x1b[44m \r\x1b[K'), [false, '']); // in a colour
});
