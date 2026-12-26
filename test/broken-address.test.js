// The rows are what Claude Code 2.1 and Codex 0.179 printed on 2026-12-23, and
// Codex 0.180 on 2026-12-26.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/xterm');
const { analyzeRendererWrappedTarget, rendererWrappedTargetsAt } = require('../src/viewer-history');
const { markedUri } = require('../src/marked-links');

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
      rendererWrappedTargetsAt(active, row, (y, x) => markedUri(terminal, y, x)).map(({ entry }) => `${entry.kind}:${entry.key}`), keys, `row ${row}`,
    ));
  });
}
