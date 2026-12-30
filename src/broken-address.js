// A web address that a CLI broke over rows of its own, put together again. The
// CLIs mark most addresses as links (OSC 8), which need none of this; these are
// the plain ones.
//
// A path put together is confirmed by its file. Nothing confirms an address, and
// a wrong one opens the wrong page, so the join rests on the break: the row had
// no room for what comes next. Measured 2026-12-23 at 44 and 100 columns:
// - Claude Code 2.1 cuts at the row's end (a code block), one cell short of it (a
//   message sent) or two (the prompt being written), and moves an address that
//   fits a row to a row of its own.
// - Codex 0.179 (a code block) breaks after a slash or a hyphen, so its rows end
//   short by less than the next piece needs. 0.180 (2026-12-26, at 40 to 72
//   columns) also breaks after a question mark, and not between a slash and a
//   digit.

const TOKEN = String.raw`[^\s<>"'\x60]`;
const BOX = '[│┃|▎]';
const ROW_END_RE = new RegExp(String.raw`(?:[ \t]+${BOX})?[ \t]*$`);
const OPENING_RE = new RegExp(String.raw`https?:\/\/${TOKEN}*$`, 'i');
const CONTINUATION_RE = new RegExp(String.raw`^((?:[ \t]{2,}|[ \t]*${BOX}[ \t]*))((?!https?:\/\/|[(\[{])${TOKEN}+)`, 'i');
const LIST_ITEM_RE = new RegExp(String.raw`^[ \t]*(?:${BOX}[ \t]*)?(?:\d{1,3}[.)]|[-*•+])(?:\s|$)`);
const MIDDLE_ROW_RE = new RegExp(String.raw`^(?:[ \t]{2,}|[ \t]*${BOX}[ \t]*)${TOKEN}+(?:[ \t]+${BOX})?[ \t]*$`);
const ADDRESS_RE = new RegExp(String.raw`^https?:\/\/${TOKEN}+[^\s<>"'\x60.,;:!?)\]}]`, 'i');
const SENTENCE_END_RE = /[.,;:!?)\]}]+$/;
const PIECE_RE = /^(?:[^/?-]|\/(?=\d))*[/?-]?/; // up to where Codex would break it next
const CUT_ROOM = 2; // the most cells a cut leaves free
const MAX_ROWS = 16;

// The cells left on a row after a part of an address, up to a box's side. `width`: what
// the row was printed for, { cols }, where the terminal has another, `grid`, by now.
function roomAfter({ line, start, text, width }) {
  const rest = line.text.slice(start + text.length);
  const box = new RegExp(`^([ \\t]*)${BOX}`).exec(rest);
  if (box) return Math.max(0, box[1].length - 1);
  if (!width) return rest.length;
  const end = line.rows.length * width.grid - rest.length; // in cells, of which a wide character has two
  return (width.cols - (end % width.cols)) % width.cols;
}

function runsOn(parts, next, length) {
  const last = parts[parts.length - 1];
  const room = roomAfter(last);
  const cut = room <= CUT_ROOM;
  const piece = PIECE_RE.exec(next.text)[0];
  // A question mark ends a sentence too: the address goes on only with what is asked.
  const broken = /[/-]$/.test(last.text) || (/\?$/.test(last.text) && /^[^\s/=]+=/.test(next.text));
  if (!cut && !(broken && piece.length > room - CUT_ROOM)) return false;
  // More than a word: what an address has in it and prose seldom does.
  if (/[/\d.#?=&%_+~]/.test(next.text.replace(SENTENCE_END_RE, ''))) return true;
  if (SENTENCE_END_RE.test(last.text)) return false;
  // A word by itself is taken for the rest of the address. One that ends just
  // where its row does, with a single word of prose below, looks the same and
  // gets that word too: it is the rarer of the two, since its length has to fit
  // the row to the cell.
  if (next.alone || /-$/.test(last.text)) return true;
  // A word, with prose after it: the address's own only if that is too long for
  // a row, or it would have been moved to one and not cut, and if its rows all
  // end in the same column, where the cut is.
  const row = last.width ? last.width.cols : last.line.rows[last.line.rows.length - 1].text.length;
  return cut && next.start + length + next.text.length > row - room && parts.every((part) => roomAfter(part) === room);
}

// `head` is a logical line of the buffer ({ text, rows }, the text with its
// trailing cells) and `lineAfter(line)` the one below it, or null. `markAt(line,
// index)` is the address of the link the CLI marked there, or null: a marked one
// goes on only where that mark does. `widthOf(line)` is roomAfter's `width`, or null.
// Returns { uri, parts: [{ line, start, end }] } for an address that `head` ends in and
// the lines below go on with, or null.
function brokenAddress(head, lineAfter, markAt = () => null, widthOf = () => null) {
  const opening = OPENING_RE.exec(head.text.replace(ROW_END_RE, ''));
  if (!opening) return null;
  const width = widthOf(head);
  const parts = [{ line: head, start: opening.index, text: opening[0], width, alone: true }];
  let mark; // read once there is a line that may go on with it
  let whole = opening[0];
  while (parts.length < MAX_ROWS) {
    const last = parts[parts.length - 1];
    const line = last.alone ? lineAfter(last.line) : null;
    const found = line && !LIST_ITEM_RE.test(line.text) && CONTINUATION_RE.exec(line.text);
    if (!found) break;
    const next = { line, start: found[1].length, text: found[2], width: widthOf(line), alone: MIDDLE_ROW_RE.test(line.text) };
    if ((next.width && next.width.cols) !== (width && width.cols)) break; // not printed with it
    if (!runsOn(parts, next, whole.length)) break;
    if (mark === undefined) mark = markAt(head, opening.index);
    if (markAt(line, next.start) !== mark) break;
    parts.push(next);
    whole += next.text;
  }
  const address = parts.length > 1 && ADDRESS_RE.exec(whole);
  if (!address) return null;
  const tail = parts[parts.length - 1];
  tail.text = tail.text.slice(0, tail.text.length - (whole.length - address[0].length));
  if (!tail.text) return null;
  return { uri: address[0], parts: parts.map(({ line, start, text }) => ({ line, start, end: start + text.length })) };
}

module.exports = { brokenAddress, MIDDLE_ROW_RE };
