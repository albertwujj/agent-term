// The words a sent message was about, beside the text its thread marks now.
//
// A send stamps each user message it hands over with its thread's quote: the
// anchor's text as the user saw it marked, the agent's repoints applied
// (thread-drafts.js stampSend). The agent then rewrites the passage and
// repoints the thread, so its mark follows the new wording, and a message
// that argued with the old wording would read as if about the new. A card
// shows the quote above such a message, with the words that are gone struck.
//
// Pure: a document's viewer and a review's page each find the text their
// thread marks now, and share what follows from it.

const { diffArrays } = require('./markdown-change-diff');

function normQuote(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

// The quote a send stamps on a message: the anchor's text, or none for an
// image, whose `snippet` is its alt text, a label rather than page text.
function quoteOfAnchor(anchor) {
  const a = anchor && typeof anchor === 'object' ? anchor : {};
  if (a.src) return '';
  return normQuote(a.snippet);
}

// Does the text the thread marks now still read as the quote? `now` is that
// text, the block the thread sits under rather than its anchor alone: an
// agent that widens or narrows the anchor leaves the words as they were.
function quoteReads(quote, now) {
  const q = normQuote(quote);
  return !!q && normQuote(now).includes(q);
}

// Which of a thread's messages show the quote they were about, as a Map from
// message index to quote. None while each quote still reads in the text the
// thread marks now (`now`, '' when the thread has no text on the page);
// otherwise the first quoted message, and each one whose quote differs from
// the one before it, so a quote stands over every message written about it.
// `skip` holds indices that say their text another way (an edit's own
// before and after, a decision's tick): they are left out of both. `as`
// reads a quote as the page shows it, where a surface's anchor keeps its
// own form (a document's heading keeps its `#` marks).
function quotesToShow(messages, now, { skip, as } = {}) {
  const quoted = [];
  (Array.isArray(messages) ? messages : []).forEach((m, i) => {
    if (skip && skip.has(i)) return;
    if (!m || (m.author || 'user') !== 'user') return;
    const q = normQuote(as ? as(m.quote || '') : m.quote);
    if (q) quoted.push([i, q]);
  });
  const shown = new Map();
  if (quoted.every(([, q]) => quoteReads(q, now))) return shown;
  let before = null;
  for (const [i, q] of quoted) {
    if (q !== before) shown.set(i, q);
    before = q;
  }
  return shown;
}

// A word as the strike weighs it: without the punctuation around it, so
// "seconds" is still there when the sentence now ends on it.
function wordKey(word) {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || word;
}

// A quote as runs of text, each `gone` when its words are no longer in the
// text the thread marks now. With no such text ('') nothing is struck: what
// took the words' place is unknown.
function quoteRuns(quote, now) {
  const q = normQuote(quote);
  const current = normQuote(now);
  if (!q) return [];
  if (!current) return [{ text: q, gone: false }];
  const tokens = q.match(/\S+|\s+/g) || [];
  const words = [];
  tokens.forEach((t, i) => { if (/\S/.test(t)) words.push(i); });
  const goneWord = new Array(words.length).fill(false);
  for (const op of diffArrays(words.map((i) => wordKey(tokens[i])), current.split(' ').map(wordKey))) {
    if (op.tag === 'delete' || op.tag === 'replace') {
      for (let k = op.i1; k < op.i2; k += 1) goneWord[k] = true;
    }
  }
  const goneToken = new Array(tokens.length).fill(false);
  words.forEach((t, k) => { goneToken[t] = goneWord[k]; });
  // A space between two struck words is struck with them, so a phrase that
  // went reads as one strike.
  tokens.forEach((t, i) => {
    if (!/\S/.test(t)) goneToken[i] = i > 0 && i < tokens.length - 1 && goneToken[i - 1] && goneToken[i + 1];
  });
  const runs = [];
  tokens.forEach((t, i) => {
    const last = runs[runs.length - 1];
    if (last && last.gone === goneToken[i]) last.text += t;
    else runs.push({ text: t, gone: goneToken[i] });
  });
  return runs;
}

module.exports = { normQuote, quoteOfAnchor, quoteReads, quotesToShow, quoteRuns };
