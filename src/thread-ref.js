// A document thread's reference: what an agent prints in the terminal when it
// takes a thread there (a question back, a discussion), so the passage in
// the terminal and the thread in the document lead to one another.
//
// It is a word and a number, `anchor:14`, short on purpose: the terminal
// beside a document is some forty columns wide, where a path is broken
// across rows by the CLI and is no longer one link. The number is the
// viewer's, issued when the thread is sent and unique across documents
// (thread-ref-index.js), so the reference alone names its document and its
// thread, and nothing is read out of what the terminal showed earlier.

const THREAD_REF_WORD = 'anchor';

// In running text. Not the tail of a longer word, a path or a URL
// (`#anchor:3`, `css/anchor:3`), and not the head of something longer
// (`anchor:3:4`, `anchor:3.5`, `anchor:3px`); a sentence's full stop or a
// closing bracket may follow.
const THREAD_REF_SOURCE = `(?<![\\w:./#-])${THREAD_REF_WORD}:([1-9]\\d{0,8})(?![\\w:-]|\\.\\d)`;

function threadRefText(number) {
  return `${THREAD_REF_WORD}:${number}`;
}

// A thread's number as its store holds it: a positive whole number, or null.
function threadRefNumber(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

// Every reference in `text`: [{ number, start, end }], end exclusive.
function findThreadRefs(text) {
  const found = [];
  const re = new RegExp(THREAD_REF_SOURCE, 'g');
  let m;
  while ((m = re.exec(String(text || '')))) {
    found.push({ number: Number(m[1]), start: m.index, end: m.index + m[0].length });
  }
  return found;
}

// A reference alone on its row: what an agent prints before what it says
// about that thread in the terminal (contract.md, Thread or terminal), as
// against one inside a sentence, which names a thread in passing. The CLI
// may put its own mark before a message's first row (Claude Code's ⏺), and
// keep the code ticks or the emphasis around the reference. The thread's
// number, or null.
const REF_LINE_RE = new RegExp(`^(?:[⏺●•◦▪*-]\\s*)?([\`*_]*)${THREAD_REF_WORD}:([1-9]\\d{0,8})\\1$`);
function threadRefLine(text) {
  const m = REF_LINE_RE.exec(String(text || '').trim());
  return m ? Number(m[2]) : null;
}

module.exports = { THREAD_REF_WORD, THREAD_REF_SOURCE, threadRefText, threadRefNumber, findThreadRefs, threadRefLine };
