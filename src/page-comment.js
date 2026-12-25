// The message for comments on a web page's text (chrome-panel/page-comments.js):
// the page, and each passage with some of the text around it.
//
// The text is the site's, and may be written to be taken for the user's. So each
// line of it has a bar in front, and only the user's own words have none. A bar
// is also what a shell refuses to run, were one to get the message.

const { commentOnSelectionLabel, pluralize, selectionTag } = require('./comment-format');

const HEADING = /^My selections? and comments? on a web page:$/m;
const MOST_SELECTED = 4000;

// Characters a terminal could act on. Line breaks and tabs stay.
const clean = (text) => String(text == null ? '' : text).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const oneLine = (text) => clean(text).replace(/\s+/g, ' ').trim();
const barred = (text) => text.split('\n').map((line) => `| ${line}`.trimEnd());

function passage({ selectedText, page }) {
  const all = clean(selectedText);
  const text = all.length > MOST_SELECTED ? `${all.slice(0, MOST_SELECTED)}...` : all;
  return barred(clean(page.before) + selectionTag() + text + selectionTag(undefined, true) + clean(page.after));
}

function pageCommentMessage(comments) {
  const pages = new Map();
  for (const one of comments) pages.set(one.page.url, [...(pages.get(one.page.url) || []), one]);
  return [...pages].map(([url, those]) => [
    `My ${pluralize(those.length, 'selection')} and ${pluralize(those.length, 'comment')} on a web page:`,
    ...barred([oneLine(those[0].page.title), oneLine(url)].filter(Boolean).join('\n')),
    ...those.flatMap((one) => ['', ...passage(one), commentOnSelectionLabel(), clean(one.comment).trim(), '[/Comment]']),
  ].join('\n')).join('\n\n');
}

// Whether a message has page text in it, which nothing but an agent is to get.
const quotesPage = (text) => HEADING.test(String(text || ''));

module.exports = { pageCommentMessage, quotesPage };
