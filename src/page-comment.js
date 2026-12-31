// The message for comments on a web page's text (chrome-panel/page-comments.js):
// the page, and each passage in the line it is on.
//
// The text is the site's, and may be written to be taken for the user's. So each
// line of it has a bar in front, and only the user's own words have none. A bar
// is also what a shell refuses to run, were one to get the message.

const { commentOnSelectionLabel, pluralize } = require('./comment-format');
const { buildTerminalCommentBatchMessage, selectionLines } = require('./terminal-annotations');
const { own } = require('./own-words');

const HEADING = /^My selections? and comments? on a web page:$/m;
const MOST_SELECTED = 4000;

// Characters a terminal could act on. Line breaks and tabs stay.
const clean = (text) => String(text == null ? '' : text).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const oneLine = (text) => clean(text).replace(/\s+/g, ' ').trim();
const barred = (text) => text.split('\n').map((line) => `| ${line}`.trimEnd());

// As a selection of output is quoted: the lines it is on, or itself where it is
// long. One that takes its line's end along, as that of a whole line does, has
// nothing of the next line.
function passage({ comment, selectedText, page }) {
  const [, first, all, last] = clean(selectedText).match(/^(\s*\n)?([^]*?)(\n\s*)?$/);
  const text = all.length > MOST_SELECTED ? `${all.slice(0, MOST_SELECTED)}...` : all;
  const before = first ? '' : clean(page.before).split('\n').pop();
  const after = last ? '' : clean(page.after).split('\n')[0];
  const lines = (before + text + after).split('\n');
  const row = lines.length - 1;
  return barred(selectionLines({
    kind: 'selection', comment, selectedText: text,
    contextLines: lines.map((line, at) => ({ row: at, text: line })),
    selection: { start: { row: 0, column: before.length }, end: { row, column: lines[row].length - after.length } },
  }).join('\n'));
}

function pageCommentMessage(comments) {
  const pages = new Map();
  for (const one of comments) pages.set(one.page.url, [...(pages.get(one.page.url) || []), one]);
  return [...pages].map(([url, those]) => [
    `My ${pluralize(those.length, 'selection')} and ${pluralize(those.length, 'comment')} on a web page:`,
    ...barred([oneLine(those[0].page.title), oneLine(url)].filter(Boolean).join('\n')),
    ...those.flatMap((one) => ['', ...passage(one), commentOnSelectionLabel(), own(clean(one.comment).trim()), '[/Comment]']),
  ].join('\n')).join('\n\n');
}

// What waits, in one message: the comments on output, and after them those on web
// pages, which wait with them. The user's words are marked in it (own-words.js).
function commentsMessage(comments) {
  const onOutput = comments.filter(({ page }) => !page);
  const onPages = comments.filter(({ page }) => page);
  return [
    ...(onOutput.length ? [buildTerminalCommentBatchMessage(onOutput, { own })] : []),
    ...(onPages.length ? [pageCommentMessage(onPages)] : []),
  ].join('\n\n');
}

// Whether a message has page text in it, which nothing but an agent is to get.
const quotesPage = (text) => HEADING.test(String(text || ''));

module.exports = { commentsMessage, quotesPage };
