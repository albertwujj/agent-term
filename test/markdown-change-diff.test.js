const {
  diffArrays,
  diffTableCells,
  findDeletionAnchorRanges,
  findInsertedTextRanges,
  findReplacementAnchor,
  getLineDiffOpcodes,
  hasNewWordSignal,
  mapIntactAnchors,
  unchangedLineShift,
} = require('../src/markdown-change-diff');
const { renderMarkdownDocument } = require('../src/markdown-render');

let passed = 0;
let failed = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function assertEqual(actual, expected, msg = '') {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr !== expectedStr) {
    throw new Error(`${msg}\n    Expected: ${expectedStr}\n    Actual:   ${actualStr}`);
  }
}

function rangeTexts(text, ranges) {
  return ranges.map((range) => text.slice(range.start, range.end));
}

async function runTests() {
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`PASS ${name}`);
      passed++;
    } catch (e) {
      console.log(`FAIL ${name}`);
      console.log(`  ${e.message}`);
      failed++;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

console.log('\n--- markdown change diff ---\n');

test('diffArrays reports a single token replacement', () => {
  assertEqual(
    diffArrays(['a', 'b', 'c'], ['a', 'x', 'c']),
    [
      { tag: 'equal', i1: 0, i2: 1, j1: 0, j2: 1 },
      { tag: 'replace', i1: 1, i2: 2, j1: 1, j2: 2 },
      { tag: 'equal', i1: 2, i2: 3, j1: 2, j2: 3 },
    ],
  );
});

test('getLineDiffOpcodes preserves separated edits', () => {
  assertEqual(
    getLineDiffOpcodes('one\ntwo\nthree\nfour', 'one\nTWO\nthree\nFOUR'),
    [
      { tag: 'equal', i1: 0, i2: 1, j1: 0, j2: 1 },
      { tag: 'replace', i1: 1, i2: 2, j1: 1, j2: 2 },
      { tag: 'equal', i1: 2, i2: 3, j1: 2, j2: 3 },
      { tag: 'replace', i1: 3, i2: 4, j1: 3, j2: 4 },
    ],
  );
});

test('findInsertedTextRanges highlights replacement text in the current document', () => {
  assertEqual(
    findInsertedTextRanges('hello terminal world', 'hello viewer world'),
    [{ start: 6, end: 12 }],
  );
});

test('findInsertedTextRanges highlights multiple inserted runs', () => {
  assertEqual(
    findInsertedTextRanges('one two three four', 'one two and three five four'),
    [
      { start: 8, end: 11 },
      { start: 18, end: 22 },
    ],
  );
});

test('findInsertedTextRanges merges adjacent changed words into one run', () => {
  // "Change one or varied" -> "Edit several different"; the trailing "words" is unchanged.
  // The three changed words highlight as a single mark (spaces included), not a stripe per word.
  assertEqual(
    findInsertedTextRanges('Change one or varied words', 'Edit several different words'),
    [{ start: 0, end: 22 }],
  );
});

test('findInsertedTextRanges ignores whitespace-only insertions', () => {
  assertEqual(findInsertedTextRanges('one two', 'one  two'), []);
});

test('findInsertedTextRanges highlights all visible text for a new block', () => {
  assertEqual(findInsertedTextRanges('', 'new block'), [{ start: 0, end: 9 }]);
});

test('findInsertedTextRanges treats deletion with punctuation handoff as no exact text insertion', () => {
  assertEqual(
    findInsertedTextRanges('List item one can be edited.', 'List item one can be.'),
    [],
  );
});

test('hasNewWordSignal requires a genuinely new word for replacement highlights', () => {
  assertEqual(hasNewWordSignal('be edited.', 'be.'), false);
  assertEqual(hasNewWordSignal('removed', 'revised'), true);
});

test('findDeletionAnchorRanges highlights one surviving word on each side', () => {
  const oldText = 'The second paragraph is useful for testing deletions. The viewer should continue.';
  const newText = 'The second paragraph is useful for testing. The viewer should continue.';
  assertEqual(rangeTexts(newText, findDeletionAnchorRanges(oldText, newText)), ['testing.', 'The']);
});

test('findDeletionAnchorRanges uses one available edge word, not two', () => {
  assertEqual(rangeTexts('foo', findDeletionAnchorRanges('foo bar', 'foo')), ['foo']);
  assertEqual(rangeTexts('bar', findDeletionAnchorRanges('foo bar', 'bar')), ['bar']);
});

test('findDeletionAnchorRanges treats punctuation handoff as a local deletion anchor', () => {
  const newText = 'List item one can be.';
  assertEqual(
    rangeTexts(newText, findDeletionAnchorRanges('List item one can be edited.', newText)),
    ['be.'],
  );
});

test('findDeletionAnchorRanges includes attached punctuation on edge deletions', () => {
  const newText = 'different areas.';
  assertEqual(
    rangeTexts(newText, findDeletionAnchorRanges('different areas of the document.', newText)),
    ['areas.'],
  );
});

test('findDeletionAnchorRanges ignores punctuation-only replacements', () => {
  assertEqual(findDeletionAnchorRanges('hello, world', 'hello. world'), []);
});

// Old id → new id, by block text, for the blocks both documents share.
function intactByText(oldSource, newSource) {
  const oldDoc = renderMarkdownDocument(oldSource);
  const newDoc = renderMarkdownDocument(newSource);
  const lines = (source, anchor) => source.split('\n').slice(anchor.startLine - 1, anchor.endLine).join(' ');
  const map = mapIntactAnchors(oldDoc.anchors, newDoc.anchors, getLineDiffOpcodes(oldSource, newSource));
  return oldDoc.anchors.map((anchor) => {
    const next = map.get(anchor.id);
    return [lines(oldSource, anchor), next ? `${anchor.id}->${next.id}` : null];
  });
}

test('mapIntactAnchors follows whole blocks below an added one to their new ids', () => {
  const before = 'Alpha.\n\nBravo.\n\nCharlie.';
  const after = 'New first.\n\nAlpha.\n\nBravo.\n\nCharlie.';
  assertEqual(intactByText(before, after), [
    ['Alpha.', 'md-a-1->md-a-2'],
    ['Bravo.', 'md-a-2->md-a-3'],
    ['Charlie.', 'md-a-3->md-a-4'],
  ]);
});

test('mapIntactAnchors leaves out a block the edit rewrote', () => {
  const before = 'Alpha.\n\nBravo.\n\nCharlie.';
  const after = 'Alpha.\n\nBravo, rewritten.\n\nCharlie.';
  assertEqual(intactByText(before, after), [
    ['Alpha.', 'md-a-1->md-a-1'],
    ['Bravo.', null],
    ['Charlie.', 'md-a-3->md-a-3'],
  ]);
});

test('mapIntactAnchors leaves out a paragraph a flush line joined', () => {
  const before = 'Alpha.\n\nBravo.\n\nCharlie.';
  const after = 'Alpha.\n\nBravo.\nand a line that joins it.\n\nCharlie.';
  assertEqual(intactByText(before, after), [
    ['Alpha.', 'md-a-1->md-a-1'],
    ['Bravo.', null],
    ['Charlie.', 'md-a-3->md-a-3'],
  ]);
});

test('unchangedLineShift is null for a range with a change inside it', () => {
  const opcodes = getLineDiffOpcodes('a\nb\nc\nd\ne', 'a\nb\nX\nd\ne');
  assertEqual(unchangedLineShift(opcodes, 1, 2), 0);
  assertEqual(unchangedLineShift(opcodes, 4, 5), 0);
  assertEqual(unchangedLineShift(opcodes, 2, 4), null);
  const inserted = getLineDiffOpcodes('a\nb\nc', 'new\nnew\na\nb\nc');
  assertEqual(unchangedLineShift(inserted, 1, 3), 2);
});

// The block that took the place of the one holding `line`, as type and lines.
function replacement(oldSource, newSource, line) {
  const oldDoc = renderMarkdownDocument(oldSource);
  const lineNo = oldSource.split('\n').indexOf(line) + 1;
  const old = oldDoc.anchors
    .filter((a) => a.startLine <= lineNo && lineNo <= a.endLine)
    .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];
  const next = findReplacementAnchor(old, renderMarkdownDocument(newSource).anchors, getLineDiffOpcodes(oldSource, newSource));
  return next && `${next.type} ${next.startLine}-${next.endLine}`;
}

test('findReplacementAnchor finds a block rewritten in place', () => {
  const before = 'Alpha.\n\nBravo.\n\nCharlie.';
  assertEqual(replacement(before, 'Alpha.\n\nBravo, rewritten\nover two lines.\n\nCharlie.', 'Bravo.'), 'paragraph_open 3-4');
  assertEqual(replacement(before, 'Alpha.\n\nBravo.\nand a joined line.\n\nCharlie.', 'Bravo.'), 'paragraph_open 3-4');
  assertEqual(replacement('Alpha.\n\nBravo.', 'Alpha.\n\nBravo, the last.', 'Bravo.'), 'paragraph_open 3-3');
  assertEqual(replacement('- one\n- two\n- three', '- one\n- two, rewritten\n- three', '- two'), 'list_item_open 2-2');
});

test('findReplacementAnchor finds nothing for a block deleted, split or turned into another kind', () => {
  const before = 'Alpha.\n\nBravo.\n\nCharlie.';
  assertEqual(replacement(before, 'Alpha.\n\nCharlie.', 'Bravo.'), null);
  assertEqual(replacement(before, 'Alpha.\n\nBravo one.\n\nBravo two.\n\nCharlie.', 'Bravo.'), null);
  assertEqual(replacement(before, 'Alpha.\n\n```\nBravo\n```\n\nCharlie.', 'Bravo.'), null);
  assertEqual(replacement(before, 'Alpha and Bravo, merged.\n\nCharlie.', 'Bravo.'), null);
});

// A table as its rows of cell keys, from 'a|b / c|d'.
const tableOf = (text) => text.split(' / ').map((row) => row.split('|'));
const cellsOf = (result) => result.cells.map((cell) => `${cell.row},${cell.col}`).join(' ');
const BEFORE = tableOf('Service|Owner|Status / svc-1|team-a|Ready / svc-2|team-b|Ready / svc-3|team-c|Hold');

test('diffTableCells marks only the cell an edit changed', () => {
  const result = diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-1|team-a|Ready / svc-2|team-b|Shipped / svc-3|team-c|Hold'));
  assertEqual(result, { cells: [{ row: 2, col: 2, was: { row: 2, col: 2 } }], cuts: [] });
  assertEqual(diffTableCells(BEFORE, BEFORE), { cells: [], cuts: [] });
});

test('diffTableCells marks every cell of a row that is new, and no other', () => {
  const result = diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-1|team-a|Ready / svc-9|team-z|New / svc-2|team-b|Ready / svc-3|team-c|Hold'));
  assertEqual(cellsOf(result), '2,0 2,1 2,2');
  assertEqual(result.cells.every((cell) => cell.was === null), true);
  assertEqual(result.cuts, []);
});

test('diffTableCells marks where a row went, between the rows it lay between', () => {
  assertEqual(diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-1|team-a|Ready / svc-3|team-c|Hold')), { cells: [], cuts: [2] });
  assertEqual(diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-1|team-a|Ready / svc-2|team-b|Ready')), { cells: [], cuts: [3] });
  assertEqual(diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-3|team-c|Hold')), { cells: [], cuts: [1] });
});

test('diffTableCells tells an edited row from a new one beside it', () => {
  // svc-2 is edited and a row is put in above it: the edit is one cell, the new row all of its own.
  const result = diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-1|team-a|Ready / svc-9|team-z|New / svc-2|team-b|Shipped / svc-3|team-c|Hold'));
  assertEqual(cellsOf(result), '2,0 2,1 2,2 3,2');
  assertEqual(result.cells[3].was, { row: 2, col: 2 });
  // And an edited row beside one that went.
  const cut = diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-2|team-b|Shipped / svc-3|team-c|Hold'));
  assertEqual(cellsOf(cut), '1,2');
  assertEqual(cut.cuts, [1]);
});

test('diffTableCells pairs a row rewritten whole with the row it replaced', () => {
  const result = diffTableCells(BEFORE, tableOf('Service|Owner|Status / svc-1|team-a|Ready / api-7|team-q|Later / svc-3|team-c|Hold'));
  assertEqual(cellsOf(result), '2,0 2,1 2,2');
  assertEqual(result.cells.map((cell) => cell.was && cell.was.row), [2, 2, 2]);
  assertEqual(result.cuts, []);
});

test('diffTableCells marks a new column down the table, and the cell that closed up where one went', () => {
  const wider = diffTableCells(BEFORE, tableOf('Service|Owner|Region|Status / svc-1|team-a|west|Ready / svc-2|team-b|east|Ready / svc-3|team-c|west|Hold'));
  assertEqual(cellsOf(wider), '0,2 1,2 2,2 3,2');
  assertEqual(wider.cells.every((cell) => cell.was === null && !cell.closed), true);
  const narrower = diffTableCells(BEFORE, tableOf('Service|Status / svc-1|Ready / svc-2|Ready / svc-3|Hold'));
  assertEqual(cellsOf(narrower), '0,1 1,1 2,1 3,1');
  assertEqual(narrower.cells.every((cell) => cell.closed === true), true);
  // The last column went: the cell now last wears it.
  assertEqual(cellsOf(diffTableCells(BEFORE, tableOf('Service|Owner / svc-1|team-a / svc-2|team-b / svc-3|team-c'))), '0,1 1,1 2,1 3,1');
});

test('diffTableCells pairs a long rewritten stretch in order', () => {
  const rows = (tag, count) => Array.from({ length: count }, (_, i) => [`${tag}-${i}`, `${tag}-owner-${i}`]);
  const result = diffTableCells([['H', 'O'], ...rows('old', 210)], [['H', 'O'], ...rows('new', 205)]);
  assertEqual(result.cells.length, 205 * 2);
  assertEqual(result.cuts, [206]);
});

runTests();
