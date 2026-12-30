const { posixFromFileUrl } = require('./wsl-unc');
const { BAND_VIEWABLE_KINDS } = require('./band-viewable');
const { FILE_EXTENSION_NAMES } = require('./file-extensions');
const { gitDiffSidePath } = require('./git-diff-header');
const { brokenAddress, MIDDLE_ROW_RE: ADDRESS_MIDDLE_ROW_RE } = require('./broken-address');
const { logicalCells } = require('./terminal-word-snap');

// review:// is printed by an agent, not typed into a browser: no parser on the
// emitting side ever checks it, so the host is the only place a malformed link
// can be caught. The one slip a model actually makes is a space between the
// scheme and the path — the launch instruction shows `review://<path>`, and a
// model writing that from memory sometimes separates the placeholder. Admit it,
// but only ahead of an absolute path: prose about "the review:// link" can then
// never be read as a package.
const URL_TOKEN_SOURCE = String.raw`[^\s<>"'\x60\x00-\x1f]`;
const URL_TOKEN_END_SOURCE = String.raw`[^\s<>"'\x60\x00-\x1f.,;:!?\)\]}>]`;
const PATH_TOKEN_SOURCE = String.raw`[a-zA-Z0-9_.+$~\/\\\u2026%-]`;
// A CLI that lays out its own text breaks a target too long for the row and
// carries the rest to the next one: Cursor inside its boxes, Codex and Claude
// Code as they word-wrap prose. Blank cells after the first fragment are not
// evidence: xterm exposes them whether or not the CLI emitted explicit padding.
// The continuation gutter is the structural signal. A right-side box glyph is
// removable row chrome, but it is not required.
const RENDERER_GUTTER_SOURCE = String.raw`(?:[ \t]{2,}|[ \t]*[│┃|▎][ \t]*)`;
const RENDERER_ROW_END_SOURCE = String.raw`(?:[ \t]+[│┃|▎])?[ \t]*`;
const RENDERER_WRAP_SOURCE = String.raw`${RENDERER_ROW_END_SOURCE}\r?\n${RENDERER_GUTTER_SOURCE}`;
// The same break inside a target already matched, where any indent will do.
const TARGET_BREAK_RE = /(?:[ \t]+[│┃|▎])?[ \t]*\r?\n[ \t]*(?:[│┃|▎][ \t]*)?/g;
// A wrapped target starts where any token can (the row's start, whitespace, an
// opening bracket or quote, a box gutter) and its continuation ends where the
// token does, so prose may surround the join on both rows. Every reconstructed
// candidate is provisional until the renderer confirms the joined file exists,
// so admitting that shape cannot make a fabricated join clickable.
const RENDERER_TOKEN_START_SOURCE = String.raw`(?<=^|[\s(\[{<"'\x60│┃|▎])`;
const RENDERER_TOKEN_END_SOURCE = String.raw`(?![a-zA-Z0-9_+$~\/\\\u2026%-]|\.[a-zA-Z0-9_])`;
const RENDERER_ROW_TAIL_END_SOURCE = String.raw`(?=[.,;:!?\)\]}>]?${RENDERER_ROW_END_SOURCE}(?:\r?\n|$))`;
// A target broken more than once has whole rows between its head and its tail:
// each a gutter and then only a fragment, not ending in a complete name
// (`extension`). Such a row is the only kind the join reads past.
function rendererMiddleRowsSource(extension) {
  return String.raw`(?:${RENDERER_WRAP_SOURCE}${PATH_TOKEN_SOURCE}+(?<!\.${extension}))*`;
}
const RENDERER_MIDDLE_ROW_RE = new RegExp(String.raw`^${RENDERER_GUTTER_SOURCE}${PATH_TOKEN_SOURCE}+${RENDERER_ROW_END_SOURCE}$`);
// The most logical lines one wrapped target is read across: a long path in a
// narrow pane, with room to spare. It bounds the read where indented
// fragment-shaped rows (a file list) follow one another.
const RENDERER_WRAP_MAX_LINES = 16;
const REVIEW_URL_FLAT_SOURCE = String.raw`review:\/\/[ \t]*\/${URL_TOKEN_SOURCE}*${URL_TOKEN_END_SOURCE}`;
// A continuation that completes the .md suffix may run on into prose. One that
// ends its row is matched whole and the canonical joined URL is checked for the
// suffix below, which admits the splits produced at narrow widths:
// "package.\n  md" and "package.m\n  d", as well as the usual "pack\n  age.md".
const REVIEW_URL_WRAPPED_SOURCE = String.raw`review:\/\/[ \t]*\/${PATH_TOKEN_SOURCE}+(?<!\.md)${rendererMiddleRowsSource('md')}${RENDERER_WRAP_SOURCE}(?:${PATH_TOKEN_SOURCE}*\.md${RENDERER_TOKEN_END_SOURCE}|${PATH_TOKEN_SOURCE}+?${RENDERER_ROW_TAIL_END_SOURCE})`;
const REVIEW_URL_SOURCE = String.raw`(?:${REVIEW_URL_WRAPPED_SOURCE}|${REVIEW_URL_FLAT_SOURCE})`;
const VIEWER_URL_SOURCE = String.raw`(?:${REVIEW_URL_SOURCE}|(?:https?|file|review):\/\/[^\s<>"'\x60\x00-\x1f]+[^\s<>"'\x60\x00-\x1f.,;:!?\)\]}>])`;
const MARKDOWN_PATH_FLAT_SOURCE = String.raw`(?:[a-zA-Z]:)?(?:[.\/\\~\u2026]|[a-zA-Z0-9_])[a-zA-Z0-9_.+$~\/\\\u2026-]*\.(?:markdown|mdown|md)\b`;
// The line reference a path can carry (`notes.md:67`, `:67-80`, `:67:5`), the
// shapes the terminal's file_line patterns read off a path printed whole.
const LINE_SUFFIX_SOURCE = String.raw`:~?\d+(?:-~?\d+|:\d+)?`;
const LINE_SUFFIX_RE = /:~?(\d+)(?:-~?\d+|:\d+)?$/;
// An explicit path (absolute, home, ./ or ../, or a drive) broken across rows,
// whose joined name ends in one of `extensions`, with the line reference it is
// printed with. The head stops short of a complete name, so a whole path
// ending one row never swallows the next row. The break may be inside the extension:
// where what is above it is a name of its own ("run.m", "js:5"), or the end of a
// sentence, only a line reference tells that the next row is the rest.
function wrappedPathSource(extensions) {
  const extension = `(?:${extensions.join('|')})`;
  const line = `(?:${LINE_SUFFIX_SOURCE})`;
  const parted = extensions.flatMap((name) => Array.from(name, (_, at) => {
    const head = name.slice(0, at);
    return `${head}${RENDERER_WRAP_SOURCE}${name.slice(at)}${line}${head && !extensions.includes(head) ? '?' : ''}`;
  })).join('|');
  const above = String.raw`${PATH_TOKEN_SOURCE}+(?<!\.${extension})${rendererMiddleRowsSource(extension)}${RENDERER_WRAP_SOURCE}`;
  return String.raw`${RENDERER_TOKEN_START_SOURCE}(?:[a-zA-Z]:[\\/]|\/|~[\\/]|\.\.?[\\/])(?:${above}${PATH_TOKEN_SOURCE}*\.${extension}${line}?|(?:${above})?${PATH_TOKEN_SOURCE}*\.(?:${parted}))${RENDERER_TOKEN_END_SOURCE}`;
}
// Codex heads each change with the file and its line counts, "• Edited
// notes.md (+1 -1)", or "  └ notes.md (+1 -1)" under "• Edited 2 files", and
// wraps that line at the line's own indent: under a "•", at the left edge.
// What stands between the verb and the counts is the path, so its rows join
// whatever their indent, and it needs neither a folder in front nor an
// extension. A renamed file is the one after the arrow.
const CHANGE_LINE_START_SOURCE = String.raw`^(?:• (?:Added|Deleted|Edited)|  └) `;
const CHANGE_LINE_RE = new RegExp(CHANGE_LINE_START_SOURCE);
const CHANGE_MIDDLE_ROW_RE = /^[ \t]*\S+[ \t]*$/;
function changeLinePathSource(ending = '') {
  const rowBreak = String.raw`[ \t]*\r?\n[ \t]*`;
  return String.raw`(?<=${CHANGE_LINE_START_SOURCE}(?:\S+ → )?)\S+(?:${rowBreak}\S+)*?${rowBreak}\S+${ending}(?=\s+\(\+\d+(?:\s|$))`;
}
const MARKDOWN_PATH_WRAPPED_SOURCE = wrappedPathSource(BAND_VIEWABLE_KINDS.md);
const MARKDOWN_CHANGE_LINE_SOURCE = changeLinePathSource(String.raw`(?<=\.(?:${BAND_VIEWABLE_KINDS.md.join('|')}))`);
const MARKDOWN_PATH_SOURCE = String.raw`(?:${MARKDOWN_CHANGE_LINE_SOURCE}|${MARKDOWN_PATH_WRAPPED_SOURCE}|${MARKDOWN_PATH_FLAT_SOURCE})`;
// The terminal joins a wrapped path to any file it knows by extension and to
// anything the viewers render (band-viewable.js), not only the md docs the
// selector lists.
const FILE_PATH_WRAPPED_SOURCE = String.raw`(?:${changeLinePathSource()}|${wrappedPathSource(
  [...new Set([...FILE_EXTENSION_NAMES, ...Object.values(BAND_VIEWABLE_KINDS).flat()])]
)})`;
const MARKDOWN_DOCUMENT_RE = /\.(?:markdown|mdown|md)$/i;
// One character that could still extend a candidate of each kind. The match
// regexes trim trailing punctuation ("https://a.com." matches "https://a.com"),
// so match.end alone cannot tell a finished candidate from one bisected by a
// chunk boundary: per-keystroke echo puts the boundary right after a typed "."
// and the trimmed match looks complete while the token is still growing.
const URL_CONTINUATION_RE = /[^\s<>"'\x60\x00-\x1f]/;
const MARKDOWN_CONTINUATION_RE = /[a-zA-Z0-9_.+$~\/\\\u2026-]/;

// End of the maximal run of continuation characters after a match: the point
// where the surrounding token is provably over.
function viewerTokenEnd(source, end, continuationRe) {
  let index = end;
  while (index < source.length && continuationRe.test(source[index])) index++;
  return index;
}

function pendingRendererWrappedReview(source, match) {
  if (!match || match.rendererWrapped || match.entry.kind !== 'review') return false;
  if (MARKDOWN_DOCUMENT_RE.test(match.entry.key)) return false;
  // Hold an incomplete review token through the line boundary long enough to
  // see whether the next PTY write supplies Cursor's indented continuation.
  // If it does not, the next non-continuation bytes commit the original token.
  const possibleContinuation = String.raw`(?:[ \t]*|${RENDERER_GUTTER_SOURCE}${PATH_TOKEN_SOURCE}*)`;
  return new RegExp(
    String.raw`^${RENDERER_ROW_END_SOURCE}(?:\r?\n${possibleContinuation})?$`
  ).test(source.slice(match.end));
}
const OSC_8_URL_RE = /\x1b\]8;[^;]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const DEFAULT_HISTORY_LIMIT = 100;
const STREAM_TAIL_CHARS = 2048;

function sameViewer(a, b) {
  return !!a && !!b && a.kind === b.kind && a.key === b.key;
}

function viewerFileUrlToPath(url) {
  try {
    const value = String(url).replace(/[?#].*$/, '');
    return posixFromFileUrl(value) || decodeURIComponent(value.replace(/^file:\/\/[^/]*/i, ''));
  } catch {
    return '';
  }
}

function viewerIdentity(entry) {
  return entry ? `${entry.kind}\0${entry.key}` : '';
}

// The key every consumer sees, with the tolerated whitespace removed, so one
// package printed both ways is one entry in history and one sighting for
// auto-open rather than two.
function canonicalViewerUrl(url) {
  return String(url || '')
    .replace(TARGET_BREAK_RE, '')
    .replace(/^(review:\/\/)[ \t]+/i, '$1');
}

function normalizeLocalPath(raw) {
  let path = String(raw || '').replace(TARGET_BREAK_RE, '');
  const wslUnc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+/i;
  if (wslUnc.test(path)) path = path.replace(wslUnc, '').replace(/\\/g, '/');
  path = path.replace(/^(?:\.\.\.|\u2026)(?:[\\/]+|[^\\/]+[\\/]+)/, '');
  return path;
}

// The fragment a wrapped match shows on each line it crosses, head first: the
// line it sits on (`lineIndex`, counted in `source`) and its columns there.
function rendererWrappedSegments(source, matchStart, raw) {
  const wraps = [...raw.matchAll(TARGET_BREAK_RE)];
  if (!wraps.length) return null;
  const before = source.slice(0, matchStart);
  const firstLine = (before.match(/\n/g) || []).length;
  const segments = [];
  let from = 0;
  let column = matchStart - (before.lastIndexOf('\n') + 1);
  const close = (to) => segments.push({
    lineIndex: firstLine + segments.length,
    start: column,
    end: column + to - from,
    text: raw.slice(from, to),
  });
  for (const wrap of wraps) {
    close(wrap.index);
    from = wrap.index + wrap[0].length;
    column = wrap[0].length - (wrap[0].lastIndexOf('\n') + 1); // the gutter
  }
  close(raw.length);
  return segments;
}

// Local paths are md docs by default, the viewer candidates the selector
// lists; `pathSource` widens that for the terminal's wrapped-target analysis,
// where a joined path to any other file is kind 'file'.
function extractViewerCandidateMatches(text, pathSource = MARKDOWN_PATH_SOURCE) {
  const source = String(text || '');
  const matches = [];
  const urlSpans = [];
  const urlRe = new RegExp(VIEWER_URL_SOURCE, 'gim');
  const pathRe = new RegExp(pathSource, 'gim');

  for (const match of source.matchAll(urlRe)) {
    const key = canonicalViewerUrl(match[0]);
    const start = match.index;
    const end = start + match[0].length;
    const kind = /^review:\/\//i.test(key) ? 'review' : 'url';
    const segments = rendererWrappedSegments(source, start, match[0]);
    // REVIEW_URL_WRAPPED_SOURCE deliberately accepts a suffix split anywhere;
    // only a complete joined package is a review candidate. The flat fallback
    // still exposes ordinary one-row review:// tokens as before.
    if (segments && kind === 'review' && !MARKDOWN_DOCUMENT_RE.test(key)) continue;
    matches.push({
      entry: { kind, key },
      start,
      end,
      tokenEnd: viewerTokenEnd(source, end, URL_CONTINUATION_RE),
      ...(segments ? { rendererWrapped: true, segments } : {}),
    });
    urlSpans.push({ start, end });
  }

  for (const match of source.matchAll(pathRe)) {
    const start = match.index;
    const end = start + match[0].length;
    if (urlSpans.some((span) => start < span.end && end > span.start)) continue;
    // A wrapped path's line reference is part of the target, not of its key:
    // the file is the same viewer entry whichever line it was printed with.
    const lineRef = LINE_SUFFIX_RE.exec(match[0]);
    // A diff header's a/ and b/ copies are the file itself (git-diff-header.js).
    const printed = normalizeLocalPath(lineRef ? match[0].slice(0, lineRef.index) : match[0]);
    const key = gitDiffSidePath(source, start, printed) || printed;
    const segments = rendererWrappedSegments(source, start, match[0]);
    if (key) matches.push({
      entry: { kind: MARKDOWN_DOCUMENT_RE.test(key) ? 'md' : 'file', key },
      start,
      end,
      tokenEnd: viewerTokenEnd(source, end, MARKDOWN_CONTINUATION_RE),
      ...(segments ? { rendererWrapped: true, segments } : {}),
      ...(lineRef ? { line: Number(lineRef[1]) } : {}),
    });
  }

  matches.sort((a, b) => a.start - b.start || a.end - b.end);
  return matches;
}

function extractViewerCandidates(text) {
  const entries = [];
  const seen = new Set();
  for (const match of extractViewerCandidateMatches(text)) {
    const id = viewerIdentity(match.entry);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push(match.entry);
  }
  return entries;
}

// The first physical xterm row of the logical line containing `row`. Native
// terminal reflow marks every continuation row with isWrapped=true; renderer
// hard-wraps do not. Keeping that distinction here lets callers reason in
// logical lines even after a window resize has introduced extra physical rows.
function bufferLogicalLineStart(buffer, row) {
  let current = Math.max(0, Number.isFinite(row) ? Math.floor(row) : 0);
  while (current > 0) {
    const line = buffer && buffer.getLine(current);
    if (!line || !line.isWrapped) break;
    current--;
  }
  return current;
}

function readBufferLogicalLine(buffer, startRow) {
  if (!buffer || typeof buffer.getLine !== 'function') return null;
  const first = buffer.getLine(startRow);
  if (!first) return null;

  const rows = [];
  const parts = [];
  let offset = 0;
  let row = startRow;
  while (row < buffer.length) {
    const line = buffer.getLine(row);
    if (!line) break;
    const text = typeof line.translateToString === 'function' ? line.translateToString() : '';
    rows.push({ row, start: offset, end: offset + text.length, text });
    parts.push(text);
    offset += text.length;

    const next = buffer.getLine(row + 1);
    if (!next || !next.isWrapped) break;
    row++;
  }

  return {
    startRow,
    endRow: row,
    text: parts.join(''),
    rows,
  };
}

function physicalSegmentsForLogicalSpan(logical, segment) {
  const pieces = [];
  for (const physical of logical.rows) {
    const start = Math.max(segment.start, physical.start);
    const end = Math.min(segment.end, physical.end);
    if (start >= end) continue;
    pieces.push({
      row: physical.row,
      start: start - physical.start,
      end: end - physical.start,
      text: logical.text.slice(start, end),
    });
  }
  return pieces;
}

// Reconstruct one renderer hard-wrap that begins on the *logical* xterm line
// at `headRow` and ends on a later one, across any whole-fragment rows between
// them: a review link, a web address (kind 'url', broken-address.js), or a path
// to a file (an md doc is kind 'md', any other file kind 'file'), with the
// `line` it was printed with, null when there is none. Any of its lines may itself span several physical rows after xterm
// reflows the scrollback on resize. Return
// physical segments so terminal decoration and hit testing can still address
// every visible fragment of the joined target, and the span each line gives up
// to it (`spans`, offsets into that line's text) so the rest of its first and
// last lines can still be matched on its own. `known` is what the text does not say:
// `uriAt(row, col)`, the address of the link the CLI marked at a cell, or null
// (marked-links.js), and `colsAt(row)`, the width that the line beginning there was
// printed for, or null where that is the terminal's (printed-widths.js).
function analyzeRendererWrappedTarget(buffer, headRow, known) {
  if (!buffer || headRow < 0) return null;
  const headStart = bufferLogicalLineStart(buffer, headRow);
  if (headStart !== headRow) return null;

  const head = readBufferLogicalLine(buffer, headStart);
  if (!head) return null;
  // The row after the head, and the next one again for as long as the last
  // read is a whole fragment that the target may run on through.
  const middleRow = CHANGE_LINE_RE.test(head.text) ? CHANGE_MIDDLE_ROW_RE : RENDERER_MIDDLE_ROW_RE;
  const read = [head];
  while (read.length < RENDERER_WRAP_MAX_LINES) {
    const last = read[read.length - 1];
    if (read.length > 1 && !middleRow.test(last.text)) break;
    const nextFirst = buffer.getLine(last.endRow + 1);
    if (!nextFirst || nextFirst.isWrapped) break;
    const next = readBufferLogicalLine(buffer, last.endRow + 1);
    if (!next) break;
    read.push(next);
  }
  if (read.length < 2) return null;

  const parsed = extractViewerCandidateMatches(
    read.map((line) => line.text).join('\n'),
    FILE_PATH_WRAPPED_SOURCE
  ).find((match) => match.rendererWrapped && match.segments[0].lineIndex === 0);
  if (!parsed) return analyzeBrokenAddress(buffer, head, known);

  const logicalLines = read.slice(0, parsed.segments.length);
  const tail = logicalLines[logicalLines.length - 1];
  const segments = parsed.segments.flatMap((segment) => (
    physicalSegmentsForLogicalSpan(logicalLines[segment.lineIndex], segment)
  ));
  if (!segments.length) return null;

  return {
    entry: { ...parsed.entry, rendererWrapped: true },
    line: parsed.line != null ? parsed.line : null,
    headRow: head.startRow,
    tailRow: tail.startRow,
    endRow: tail.endRow,
    signature: logicalLines.map((line) => line.text).join('\n'),
    lines: logicalLines,
    spans: parsed.segments.map((segment) => ({
      row: logicalLines[segment.lineIndex].startRow,
      start: segment.start,
      end: segment.end,
    })),
    segments,
  };
}

function analyzeBrokenAddress(buffer, head, { uriAt, colsAt } = {}) {
  const found = brokenAddress(head, (line) => {
    const next = buffer.getLine(line.endRow + 1);
    return next && !next.isWrapped ? readBufferLogicalLine(buffer, line.endRow + 1) : null;
  }, uriAt && ((line, index) => {
    const at = logicalCells(buffer, line.startRow).cells[index];
    return at ? uriAt(at.row, at.col) : null;
  }), colsAt && ((line) => {
    const cols = colsAt(line.startRow);
    return cols ? { cols, grid: buffer.getLine(line.startRow).length } : null;
  }));
  if (!found) return null;
  const lines = found.parts.map(({ line }) => line);
  const tail = lines[lines.length - 1];
  return {
    entry: { kind: 'url', key: found.uri, rendererWrapped: true },
    line: null,
    headRow: head.startRow,
    tailRow: tail.startRow,
    endRow: tail.endRow,
    signature: lines.map((line) => line.text).join('\n'),
    lines,
    spans: found.parts.map(({ line, start, end }) => ({ row: line.startRow, start, end })),
    segments: found.parts.flatMap(({ line, start, end }) => physicalSegmentsForLogicalSpan(line, { start, end })),
  };
}

// Where the run of renderer-wrapped targets holding the logical line at `row`
// begins: that line's start, backed up to the head of each target it or an
// earlier head continues. A line above is passed over while it is a whole
// fragment (the middle of a target whose head is higher still), never further.
function rendererWrappedRunStart(buffer, row, known) {
  let start = bufferLogicalLineStart(buffer, row);
  let probe = start;
  for (let hops = 1; probe > 0 && hops < RENDERER_WRAP_MAX_LINES; hops++) {
    probe = bufferLogicalLineStart(buffer, probe - 1);
    const analysis = analyzeRendererWrappedTarget(buffer, probe, known);
    if (analysis && analysis.tailRow >= start) {
      start = probe;
      hops = 0;
      continue;
    }
    const line = readBufferLogicalLine(buffer, probe);
    if (!line || ![CHANGE_MIDDLE_ROW_RE, RENDERER_MIDDLE_ROW_RE, ADDRESS_MIDDLE_ROW_RE]
      .some((middleRow) => middleRow.test(line.text))) break;
  }
  return start;
}

// The renderer-wrapped targets with a fragment on the logical line starting at
// `logicalStart`, as a decoration pass chains them from the run's head: the
// one the line continues or sits in the middle of, and the one it begins.
function rendererWrappedTargetsAt(buffer, logicalStart, known) {
  const analyses = [];
  for (let analysis = analyzeRendererWrappedTarget(buffer, rendererWrappedRunStart(buffer, logicalStart, known), known);
    analysis && analysis.headRow <= logicalStart;
    analysis = analyzeRendererWrappedTarget(buffer, analysis.tailRow, known)) {
    if (analysis.tailRow >= logicalStart) analyses.push(analysis);
  }
  return analyses;
}

function stripTerminalSequences(text) {
  return String(text || '')
    // OSC sequences, including an incomplete sequence at the end of a chunk.
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
    // SGR styling can bisect a visible URL/path and should collapse away. Other
    // CSI controls move/erase the alt screen, so preserve them as a text boundary
    // instead of concatenating unrelated repaint regions into one fake token.
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, (sequence) => sequence.endsWith('m') ? '' : '\n')
    // Do not let a CSI split across PTY chunks terminate a partial candidate.
    .replace(/\x1b\[[0-?]*[ -/]*$/, '')
    // Short ESC controls such as charset selection.
    .replace(/\x1b[()][0-2A-Z]/g, '');
}

function parseLimit(options) {
  if (Number.isFinite(options)) return Math.max(1, Math.floor(options));
  if (options && Number.isFinite(options.limit)) return Math.max(1, Math.floor(options.limit));
  return DEFAULT_HISTORY_LIMIT;
}

class ViewerStreamAccumulator {
  constructor(options = {}) {
    this.limit = parseLimit(options);
    this._entries = [];
    this._rawTail = '';
  }

  _record(entry, captured) {
    const existing = this._entries.findIndex((candidate) => sameViewer(candidate, entry));
    if (existing !== -1) this._entries.splice(existing, 1);
    this._entries.unshift({ ...entry });
    if (this._entries.length > this.limit) this._entries.length = this.limit;

    const duplicate = captured.findIndex((candidate) => sameViewer(candidate, entry));
    if (duplicate !== -1) captured.splice(duplicate, 1);
    captured.unshift({ ...entry });
  }

  push(chunk) {
    const next = String(chunk || '');
    if (!next) return [];

    const raw = this._rawTail + next;
    const rawBoundary = this._rawTail.length;
    const cleanTail = stripTerminalSequences(this._rawTail);
    const clean = stripTerminalSequences(raw);
    const captured = [];

    for (const match of extractViewerCandidateMatches(clean)) {
      // Both checks use the surrounding token's end, not the match's: the
      // regexes trim trailing punctuation, so "https://code" + "." parses as
      // a complete-looking match one character short of the boundary while the
      // user is still typing ".example.com". Only a character the candidate
      // could never contain proves the token is over.
      //
      // `<`, not `<=`: a token ending exactly at the old tail boundary was
      // deliberately deferred; capture it now when this chunk supplies a delimiter.
      if (match.tokenEnd < cleanTail.length) continue;
      if (pendingRendererWrappedReview(clean, match)) continue;
      // A token touching the chunk boundary may continue in the next write.
      // Wait for a delimiter instead of caching a permanently truncated URL/path.
      if (match.tokenEnd === clean.length) continue;
      this._record({
        ...match.entry,
        ...(match.rendererWrapped ? { rendererWrapped: true } : {}),
      }, captured);
    }

    // OSC 8 targets are not rendered as text, so harvest their URI before OSC
    // stripping. This is especially important for full-screen TUI hyperlinks.
    OSC_8_URL_RE.lastIndex = 0;
    let oscMatch;
    while ((oscMatch = OSC_8_URL_RE.exec(raw)) !== null) {
      if (oscMatch.index + oscMatch[0].length <= rawBoundary) continue;
      for (const entry of extractViewerCandidates(oscMatch[1])) {
        if (entry.kind !== 'md') this._record(entry, captured);
      }
    }

    this._rawTail = raw.length > STREAM_TAIL_CHARS ? raw.slice(-STREAM_TAIL_CHARS) : raw;
    return captured;
  }

  entries() {
    return this._entries.map((entry) => ({ ...entry }));
  }

  remove(entry) {
    const index = this._entries.findIndex((candidate) => sameViewer(candidate, entry));
    if (index !== -1) this._entries.splice(index, 1);
  }

  clear() {
    this._entries.length = 0;
    this._rawTail = '';
  }
}

// Every candidate the buffer holds from `startRow` down, in buffer order, each
// with the head row of the logical line it starts on — the row a marker can
// follow as output scrolls. The walk is by logical line (soft-wrapped rows
// rejoined, renderer hard-wraps left as the newline + gutter the extractor
// reconstructs), so a wrapped copy is one match on its first row; a copy
// printed twice is two matches. `startRow` is widened to its logical line's
// start so a window never begins mid-line.
function collectBufferViewerMatchRows(buffer, startRow = 0) {
  if (!buffer || typeof buffer.getLine !== 'function') return [];
  const length = Number.isFinite(buffer.length) ? buffer.length : 0;
  const heads = []; // { row, start }: where each logical line begins in the joined text
  const parts = [];
  let offset = 0;

  for (let row = bufferLogicalLineStart(buffer, startRow); row < length;) {
    const logical = readBufferLogicalLine(buffer, row);
    if (!logical) {
      row++;
      continue;
    }
    heads.push({ row, start: offset });
    parts.push(logical.text);
    offset += logical.text.length + 1;
    row = logical.endRow + 1;
  }

  const matches = [];
  let head = 0;
  for (const match of extractViewerCandidateMatches(parts.join('\n'))) {
    while (head + 1 < heads.length && heads[head + 1].start <= match.start) head++;
    matches.push({
      entry: {
        ...match.entry,
        ...(match.rendererWrapped ? { rendererWrapped: true } : {}),
      },
      row: heads[head].row,
    });
  }
  return matches;
}

function collectBufferViewerCandidates(buffer) {
  const entries = [];
  const seen = new Set();
  const discovered = collectBufferViewerMatchRows(buffer);
  for (let index = discovered.length - 1; index >= 0; index--) {
    const { entry } = discovered[index];
    const id = viewerIdentity(entry);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push(entry);
  }
  return entries;
}

function uniqueEntries(entries) {
  const result = [];
  const seen = new Set();
  for (const entry of entries || []) {
    if (!entry || !entry.kind || !entry.key) continue;
    const id = viewerIdentity(entry);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push({ kind: entry.kind, key: entry.key });
  }
  return result;
}

// The selector's list in two tiers: viewers the user opened, most recent first,
// then candidates the terminal printed that were never opened, most recently
// printed first. The viewed tier is the user's own path through the docs, so
// with the open viewer left out its top row is one hop back and the row under
// it two. record() extends the path; merge() supplies the printed tier, which
// is replaced whole each time since the stream and scrollback are re-read
// before every selector open. The path persists for the session.
class ViewerHistory {
  constructor(options = {}) {
    this.limit = parseLimit(options);
    this._viewed = [];
    this._printed = [];
    this._currentIdentity = '';
  }

  get current() {
    const entry = this._viewed.find((candidate) => viewerIdentity(candidate) === this._currentIdentity);
    return entry ? { ...entry } : null;
  }

  // Both tiers in list order, each entry flagged with the tier it sits in.
  entries() {
    const viewed = this._viewed.map((entry) => ({ ...entry, viewed: true }));
    const printed = this._printed
      .filter((entry) => !this._viewed.some((candidate) => sameViewer(candidate, entry)))
      .map((entry) => ({ ...entry, viewed: false }));
    return [...viewed, ...printed];
  }

  merge(discovered) {
    this._printed = uniqueEntries(discovered);
  }

  record(entry) {
    const normalized = uniqueEntries([entry])[0];
    if (!normalized) return;
    this._viewed = [normalized, ...this._viewed.filter((candidate) => !sameViewer(candidate, normalized))]
      .slice(0, this.limit);
    this._currentIdentity = viewerIdentity(normalized);
  }

  // ✕ on the band: the user is done with the open viewer, so it leaves the
  // path and the row before it becomes the top. It stays a printed candidate
  // if the terminal showed it.
  dismissCurrent() {
    const identity = this._currentIdentity;
    this._viewed = this._viewed.filter((entry) => viewerIdentity(entry) !== identity);
    this._currentIdentity = '';
  }

  remove(entry) {
    if (viewerIdentity(entry) === this._currentIdentity) this._currentIdentity = '';
    this._viewed = this._viewed.filter((candidate) => !sameViewer(candidate, entry));
    this._printed = this._printed.filter((candidate) => !sameViewer(candidate, entry));
  }
}

// Negative validation is sticky for the session so a dead scrollback entry
// does not disappear from the denominator and then get re-added on every scan.
// A fresh PTY sighting calls observe(), allowing a newly created file to retry.
class ViewerValidationMemory {
  constructor() {
    this._rejected = new Set();
  }

  reject(entry) {
    const identity = viewerIdentity(entry);
    if (identity) this._rejected.add(identity);
  }

  observe(entry) {
    this._rejected.delete(viewerIdentity(entry));
  }

  isRejected(entry) {
    return this._rejected.has(viewerIdentity(entry));
  }

  clear() {
    this._rejected.clear();
  }
}

module.exports = {
  VIEWER_URL_SOURCE,
  ViewerHistory,
  ViewerStreamAccumulator,
  ViewerValidationMemory,
  analyzeRendererWrappedTarget,
  bufferLogicalLineStart,
  canonicalViewerUrl,
  collectBufferViewerCandidates,
  collectBufferViewerMatchRows,
  extractViewerCandidateMatches,
  extractViewerCandidates,
  readBufferLogicalLine,
  rendererWrappedRunStart,
  rendererWrappedTargetsAt,
  sameViewer,
  stripTerminalSequences,
  viewerFileUrlToPath,
};
