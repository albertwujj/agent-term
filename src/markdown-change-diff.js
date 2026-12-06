function diffArrays(a, b) {
  const oldItems = Array.isArray(a) ? a : [];
  const newItems = Array.isArray(b) ? b : [];
  const prefixLength = commonPrefixLength(oldItems, newItems);
  const suffixLength = commonSuffixLength(oldItems, newItems, prefixLength);
  const prefixOpcode = prefixLength > 0
    ? [{ tag: 'equal', i1: 0, i2: prefixLength, j1: 0, j2: prefixLength }]
    : [];
  const oldEnd = oldItems.length - suffixLength;
  const newEnd = newItems.length - suffixLength;
  const oldMiddle = oldItems.slice(prefixLength, oldEnd);
  const newMiddle = newItems.slice(prefixLength, newEnd);
  const suffixOpcode = suffixLength > 0
    ? [{
        tag: 'equal',
        i1: oldEnd,
        i2: oldItems.length,
        j1: newEnd,
        j2: newItems.length,
      }]
    : [];

  if (oldMiddle.length === 0 && newMiddle.length === 0) {
    return [...prefixOpcode, ...suffixOpcode];
  }
  if (oldMiddle.length === 0) {
    return [
      ...prefixOpcode,
      { tag: 'insert', i1: prefixLength, i2: prefixLength, j1: prefixLength, j2: newEnd },
      ...suffixOpcode,
    ];
  }
  if (newMiddle.length === 0) {
    return [
      ...prefixOpcode,
      { tag: 'delete', i1: prefixLength, i2: oldEnd, j1: prefixLength, j2: prefixLength },
      ...suffixOpcode,
    ];
  }

  // Avoid a pathological pause during polling. The fallback is still correct
  // enough for highlighting: it marks the changed middle as one replacement.
  if (oldMiddle.length * newMiddle.length > 4_000_000) {
    return [
      ...prefixOpcode,
      { tag: 'replace', i1: prefixLength, i2: oldEnd, j1: prefixLength, j2: newEnd },
      ...suffixOpcode,
    ];
  }

  const middleOpcodes = diffArraysWithLcs(oldMiddle, newMiddle)
    .map((op) => ({
      tag: op.tag,
      i1: op.i1 + prefixLength,
      i2: op.i2 + prefixLength,
      j1: op.j1 + prefixLength,
      j2: op.j2 + prefixLength,
    }));
  return [...prefixOpcode, ...middleOpcodes, ...suffixOpcode];
}

function commonPrefixLength(a, b) {
  const max = Math.min(a.length, b.length);
  let index = 0;
  while (index < max && a[index] === b[index]) index += 1;
  return index;
}

function commonSuffixLength(a, b, prefixLength) {
  const max = Math.min(a.length, b.length) - prefixLength;
  let count = 0;
  while (count < max && a[a.length - 1 - count] === b[b.length - 1 - count]) count += 1;
  return count;
}

function diffArraysWithLcs(oldItems, newItems) {
  const n = oldItems.length;
  const m = newItems.length;
  const stride = m + 1;
  const table = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * stride + j] = oldItems[i] === newItems[j]
        ? table[(i + 1) * stride + j + 1] + 1
        : Math.max(table[(i + 1) * stride + j], table[i * stride + j + 1]);
    }
  }

  const edits = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldItems[i] === newItems[j]) {
      edits.push({ type: 'equal' });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * stride + j] >= table[i * stride + j + 1]) {
      edits.push({ type: 'delete' });
      i += 1;
    } else {
      edits.push({ type: 'insert' });
      j += 1;
    }
  }
  while (i < n) {
    edits.push({ type: 'delete' });
    i += 1;
  }
  while (j < m) {
    edits.push({ type: 'insert' });
    j += 1;
  }

  return editsToOpcodes(edits);
}

function editsToOpcodes(edits) {
  const raw = [];
  let i = 0;
  let j = 0;
  let current = null;

  function flush() {
    if (!current) return;
    raw.push(current);
    current = null;
  }

  for (const edit of edits) {
    if (!current || current.tag !== edit.type) {
      flush();
      current = { tag: edit.type, i1: i, i2: i, j1: j, j2: j };
    }

    if (edit.type === 'equal') {
      i += 1;
      j += 1;
    } else if (edit.type === 'delete') {
      i += 1;
    } else if (edit.type === 'insert') {
      j += 1;
    }
    current.i2 = i;
    current.j2 = j;
  }
  flush();

  const opcodes = [];
  for (let index = 0; index < raw.length; index++) {
    const op = raw[index];
    const next = raw[index + 1];
    if (op.tag === 'delete' && next && next.tag === 'insert') {
      opcodes.push({
        tag: 'replace',
        i1: op.i1,
        i2: op.i2,
        j1: next.j1,
        j2: next.j2,
      });
      index += 1;
    } else if (op.tag === 'insert' && next && next.tag === 'delete') {
      opcodes.push({
        tag: 'replace',
        i1: next.i1,
        i2: next.i2,
        j1: op.j1,
        j2: op.j2,
      });
      index += 1;
    } else {
      opcodes.push(op);
    }
  }

  return opcodes;
}

function splitSourceLines(source) {
  return String(source == null ? '' : source).split('\n');
}

function getLineDiffOpcodes(oldSource, newSource) {
  return diffArrays(splitSourceLines(oldSource), splitSourceLines(newSource));
}

// How far an edit moved old lines startLine..endLine (1-based, inclusive):
// the shift when they all sit in one unchanged run, null when the edit
// touched any of them or anything between them.
function unchangedLineShift(opcodes, startLine, endLine) {
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine) || endLine < startLine) return null;
  const run = (opcodes || []).find((op) => op && op.tag === 'equal' && op.i1 < startLine && endLine <= op.i2);
  return run ? run.j1 - run.i1 : null;
}

// Old anchor id → new anchor for every block an edit left whole: its lines
// sit in one unchanged run, and the new document has a block of the same kind
// over exactly the shifted lines. A line added flush against a paragraph joins
// it, so a block whose bounds moved is not whole either. Anchor ids count
// blocks from the top, so a whole block still gets a new id once the edit adds
// or removes a block above it.
function mapIntactAnchors(oldAnchors, newAnchors, opcodes) {
  const byLines = new Map();
  for (const anchor of newAnchors || []) {
    if (anchor) byLines.set(`${anchor.type}:${anchor.startLine}:${anchor.endLine}`, anchor);
  }
  const map = new Map();
  for (const anchor of oldAnchors || []) {
    if (!anchor) continue;
    const shift = unchangedLineShift(opcodes, anchor.startLine, anchor.endLine);
    if (shift === null) continue;
    const next = byLines.get(`${anchor.type}:${anchor.startLine + shift}:${anchor.endLine + shift}`);
    if (next) map.set(anchor.id, next);
  }
  return map;
}

// Where old line `line` sits in the new source when an unchanged run carries
// it. The edges map to the edges: 0 is above the top, and a line past the old
// end is past the new end. Null when the edit changed that line.
function mapUnchangedLine(opcodes, line) {
  const ops = opcodes || [];
  if (line <= 0) return 0;
  const last = ops[ops.length - 1];
  if (!last || line > last.i2) return last ? last.j2 + 1 : null;
  const shift = unchangedLineShift(ops, line, line);
  return shift === null ? null : line + shift;
}

// The block an edit wrote in place of an old one: the lines on either side
// of the old block are unchanged, and between them the new document holds
// one block of the same kind, with whatever it nests or whatever wraps just
// it. Null when the edit deleted the block, split or merged it, or reached
// past it.
function findReplacementAnchor(oldAnchor, newAnchors, opcodes) {
  if (!oldAnchor) return null;
  const above = mapUnchangedLine(opcodes, oldAnchor.startLine - 1);
  const below = mapUnchangedLine(opcodes, oldAnchor.endLine + 1);
  if (above === null || below === null) return null;
  const between = (newAnchors || []).filter((anchor) => anchor && anchor.startLine > above && anchor.endLine < below);
  const block = between
    .filter((anchor) => anchor.type === oldAnchor.type)
    .sort((a, b) => (b.endLine - b.startLine) - (a.endLine - a.startLine))[0];
  if (!block) return null;
  const within = (inner, outer) => outer.startLine <= inner.startLine && inner.endLine <= outer.endLine;
  return between.every((anchor) => within(anchor, block) || within(block, anchor)) ? block : null;
}

const TEXT_TOKEN_RE = /\S+|\s+/g;

function tokenizeTextWithOffsets(text) {
  const source = String(text == null ? '' : text);
  const tokens = [];
  let match;
  TEXT_TOKEN_RE.lastIndex = 0;
  while ((match = TEXT_TOKEN_RE.exec(source))) {
    tokens.push({
      value: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

function trimWhitespaceRange(text, start, end) {
  let from = Math.max(0, start);
  let to = Math.max(from, end);
  while (from < to && /\s/.test(text[from])) from += 1;
  while (to > from && /\s/.test(text[to - 1])) to -= 1;
  return from < to ? { start: from, end: to } : null;
}

function mergeRanges(ranges) {
  const sorted = ranges
    .filter((range) => range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

// A contiguous multi-word edit fragments into one changed range per word, because
// the tokenizer emits the interword spaces as their own tokens and the diff aligns
// those identical spaces as unchanged. Bridge ranges whose gap is only whitespace
// so a run of adjacent changed words reads as one mark, not a stripe per word. A gap
// holding any non-whitespace (an unchanged word between two changed ones) stays split.
function mergeRangesAcrossWhitespace(ranges, text) {
  const source = String(text == null ? '' : text);
  const bridged = [];
  for (const range of mergeRanges(ranges)) {
    const last = bridged[bridged.length - 1];
    if (last && !/\S/.test(source.slice(last.end, range.start))) {
      last.end = Math.max(last.end, range.end);
    } else {
      bridged.push({ start: range.start, end: range.end });
    }
  }
  return bridged;
}

function getWordList(text) {
  return String(text == null ? '' : text).toLowerCase().match(/[a-z0-9_]+/g) || [];
}

function getWordSet(text) {
  return new Set(getWordList(text));
}

function hasNewWordSignal(oldText, newText) {
  const oldWords = getWordSet(oldText);
  const newWords = getWordSet(newText);
  if (newWords.size === 0) return false;
  for (const word of newWords) {
    if (!oldWords.has(word)) return true;
  }
  return false;
}

function hasDeletedWordSignal(oldText, newText) {
  const newCounts = new Map();
  for (const word of getWordList(newText)) {
    newCounts.set(word, (newCounts.get(word) || 0) + 1);
  }

  for (const word of getWordList(oldText)) {
    const count = newCounts.get(word) || 0;
    if (count <= 0) return true;
    newCounts.set(word, count - 1);
  }
  return false;
}

function getWordRanges(text) {
  const source = String(text == null ? '' : text);
  const ranges = [];
  const re = /[A-Za-z0-9_]+/g;
  let match;
  while ((match = re.exec(source))) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function isWordChar(char) {
  return /[A-Za-z0-9_]/.test(char);
}

function isWhitespaceChar(char) {
  return /\s/.test(char);
}

function expandRangeWithAttachedPunctuation(text, range) {
  const source = String(text == null ? '' : text);
  if (!range) return null;
  let start = Math.max(0, range.start);
  let end = Math.max(start, range.end);

  while (start > 0 && !isWhitespaceChar(source[start - 1]) && !isWordChar(source[start - 1])) {
    start -= 1;
  }
  while (end < source.length && !isWhitespaceChar(source[end]) && !isWordChar(source[end])) {
    end += 1;
  }

  return end > start ? { start, end } : null;
}

function getPunctuationRanges(text) {
  const source = String(text == null ? '' : text);
  const ranges = [];
  const re = /[^\sA-Za-z0-9_]+/g;
  let match;
  while ((match = re.exec(source))) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function getAnchorUnitRanges(text) {
  const source = String(text == null ? '' : text);
  const words = getWordRanges(source).map((range) => expandRangeWithAttachedPunctuation(source, range)).filter(Boolean);
  return words.length > 0 ? words : getPunctuationRanges(source);
}

function addSurroundingAnchorRanges(ranges, text, offset) {
  const units = getAnchorUnitRanges(text);
  if (units.length === 0) return;

  const position = Math.max(0, Math.min(String(text || '').length, Number(offset) || 0));
  let before = null;
  let after = null;
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (unit.end <= position) {
      before = unit;
      continue;
    }
    if (unit.start >= position) {
      after = unit;
      break;
    }
    before = unit;
    after = units[i + 1] || null;
    break;
  }
  if (!before && !after) before = units[units.length - 1];

  if (before) ranges.push(before);
  if (after && (!before || after.start !== before.start || after.end !== before.end)) ranges.push(after);
}

function getTokenText(source, tokens, start, end) {
  const first = tokens[start];
  const last = tokens[end - 1];
  return first && last ? String(source || '').slice(first.start, last.end) : '';
}

function getTokenStartOrEnd(tokens, index, fallback, edge = 'start') {
  const token = tokens[index];
  if (!token) return fallback;
  return edge === 'end' ? token.end : token.start;
}

function findDeletionAnchorRanges(oldText, newText) {
  const oldSource = String(oldText == null ? '' : oldText);
  const newSource = String(newText == null ? '' : newText);
  if (!oldSource || !newSource || oldSource === newSource) return [];

  const oldTokens = tokenizeTextWithOffsets(oldSource);
  const newTokens = tokenizeTextWithOffsets(newSource);
  const opcodes = diffArrays(
    oldTokens.map((token) => token.value),
    newTokens.map((token) => token.value),
  );
  const ranges = [];

  for (const op of opcodes) {
    if (op.tag === 'delete') {
      const oldSegment = getTokenText(oldSource, oldTokens, op.i1, op.i2);
      if (!hasDeletedWordSignal(oldSegment, '')) continue;
      addSurroundingAnchorRanges(
        ranges,
        newSource,
        getTokenStartOrEnd(newTokens, op.j1, newSource.length),
      );
    } else if (op.tag === 'replace') {
      const oldSegment = getTokenText(oldSource, oldTokens, op.i1, op.i2);
      const newSegment = getTokenText(newSource, newTokens, op.j1, op.j2);
      if (hasNewWordSignal(oldSegment, newSegment) || !hasDeletedWordSignal(oldSegment, newSegment)) continue;
      addSurroundingAnchorRanges(
        ranges,
        newSource,
        getTokenStartOrEnd(newTokens, op.j2 - 1, newSource.length, 'end'),
      );
    }
  }

  return mergeRanges(ranges);
}

function findInsertedTextRanges(oldText, newText) {
  const oldSource = String(oldText == null ? '' : oldText);
  const newSource = String(newText == null ? '' : newText);
  if (!newSource) return [];
  if (!oldSource) {
    const full = trimWhitespaceRange(newSource, 0, newSource.length);
    return full ? [full] : [];
  }

  const oldTokens = tokenizeTextWithOffsets(oldSource);
  const newTokens = tokenizeTextWithOffsets(newSource);
  const opcodes = diffArrays(
    oldTokens.map((token) => token.value),
    newTokens.map((token) => token.value),
  );
  const ranges = [];
  for (const op of opcodes) {
    if (op.tag !== 'insert' && op.tag !== 'replace') continue;
    const first = newTokens[op.j1];
    const last = newTokens[op.j2 - 1];
    if (!first || !last) continue;
    if (op.tag === 'replace') {
      const oldFirst = oldTokens[op.i1];
      const oldLast = oldTokens[op.i2 - 1];
      const oldSegment = oldFirst && oldLast ? oldSource.slice(oldFirst.start, oldLast.end) : '';
      const newSegment = newSource.slice(first.start, last.end);
      if (!hasNewWordSignal(oldSegment, newSegment)) continue;
    }
    const range = trimWhitespaceRange(newSource, first.start, last.end);
    if (range) ranges.push(range);
  }
  return mergeRangesAcrossWhitespace(ranges, newSource);
}

// Old rows [i1, i2) and new rows [j1, j2) of a changed stretch of a table,
// paired where a new row is an old one edited: the two share at least half
// their cells. In order, and the pairing that keeps the most cells alike.
function pairAlikeRows(oldRows, newRows, { i1, i2, j1, j2 }) {
  const m = i2 - i1;
  const n = j2 - j1;
  if (!m || !n) return [];
  const alike = (a, b) => {
    const same = a.length === b.length
      ? a.reduce((count, cell, k) => count + (cell === b[k] ? 1 : 0), 0)
      : diffArrays(a, b).reduce((count, op) => count + (op.tag === 'equal' ? op.i2 - op.i1 : 0), 0);
    return same > 0 && same * 2 >= Math.max(a.length, b.length) ? same : 0;
  };
  // Cells edited in place, the usual edit: every row is still its own.
  if (m === n) {
    const inPlace = [];
    for (let k = 0; k < m && alike(oldRows[i1 + k], newRows[j1 + k]); k++) inPlace.push([i1 + k, j1 + k]);
    if (inPlace.length === m) return inPlace;
  }
  if (m * n > 40000) return []; // a table rewritten wholesale pairs in order
  const stride = n + 1;
  const scores = new Uint16Array(m * n);
  const best = new Uint32Array((m + 1) * stride);
  for (let a = m - 1; a >= 0; a--) {
    for (let b = n - 1; b >= 0; b--) {
      const score = alike(oldRows[i1 + a], newRows[j1 + b]);
      scores[a * n + b] = score;
      best[a * stride + b] = Math.max(
        best[(a + 1) * stride + b],
        best[a * stride + b + 1],
        score ? score + best[(a + 1) * stride + b + 1] : 0,
      );
    }
  }
  const pairs = [];
  let a = 0;
  let b = 0;
  while (a < m && b < n) {
    const score = scores[a * n + b];
    if (score && best[a * stride + b] === score + best[(a + 1) * stride + b + 1]) {
      pairs.push([i1 + a, j1 + b]);
      a += 1;
      b += 1;
    } else if (best[(a + 1) * stride + b] >= best[a * stride + b + 1]) {
      a += 1;
    } else {
      b += 1;
    }
  }
  return pairs;
}

// What an edit did to a table, cell by cell. A table is its rows, a row the
// keys of its cells (what each shows). Rows the edit left alone pair off
// first; between them an edited row is paired with the old row it came from
// (pairAlikeRows), and what is left pairs in order. Returns the new table's
// changed cells, each { row, col, was }: `was` is the old cell it replaced,
// null for a cell that is new, and `closed` marks the cell that closed up
// where one was taken out of its row. `cuts` are where whole rows went: the
// index of the new row each lay before (the row count: after the last row).
function diffTableCells(oldRows, newRows) {
  const before = Array.isArray(oldRows) ? oldRows : [];
  const after = Array.isArray(newRows) ? newRows : [];
  const cells = [];
  const cuts = [];
  const seen = new Set();
  const mark = (row, col, was, closed = false) => {
    if (seen.has(`${row},${col}`)) return;
    seen.add(`${row},${col}`);
    cells.push(closed ? { row, col, was: null, closed: true } : { row, col, was });
  };
  const cut = (row) => { if (!cuts.includes(row)) cuts.push(row); };
  const added = (j) => after[j].forEach((_, col) => mark(j, col, null));
  const edited = (i, j) => {
    const was = before[i];
    const now = after[j];
    if (was.length === now.length) {
      now.forEach((cell, col) => { if (cell !== was[col]) mark(j, col, { row: i, col }); });
      return;
    }
    for (const op of diffArrays(was, now)) {
      if (op.tag === 'equal') continue;
      if (op.j1 === op.j2) {
        if (now.length) mark(j, Math.min(op.j1, now.length - 1), null, true);
        continue;
      }
      for (let col = op.j1; col < op.j2; col++) {
        const from = op.i1 + (col - op.j1);
        mark(j, col, from < op.i2 ? { row: i, col: from } : null);
      }
    }
  };
  const key = (row) => row.join('\u0001');
  for (const op of diffArrays(before.map(key), after.map(key))) {
    if (op.tag === 'equal') continue;
    let i = op.i1;
    let j = op.j1;
    // The rows between two pairs: in order while both last, then the rest
    // are new rows, or rows that went.
    const settle = (iEnd, jEnd) => {
      while (i < iEnd && j < jEnd) edited(i++, j++);
      while (j < jEnd) added(j++);
      if (i < iEnd) cut(jEnd);
      i = iEnd;
    };
    for (const [pi, pj] of pairAlikeRows(before, after, op)) {
      settle(pi, pj);
      edited(pi, pj);
      i = pi + 1;
      j = pj + 1;
    }
    settle(op.i2, op.j2);
  }
  return { cells, cuts };
}

module.exports = {
  diffArrays,
  diffTableCells,
  findDeletionAnchorRanges,
  findInsertedTextRanges,
  findReplacementAnchor,
  getLineDiffOpcodes,
  hasNewWordSignal,
  mapIntactAnchors,
  tokenizeTextWithOffsets,
  unchangedLineShift,
};
