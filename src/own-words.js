// The user's own words in a comment's message, kept in sight in the CLI's prompt.
//
// A comment goes to the CLI with the text it is on, as a paste. Claude Code shows a
// paste of more than three lines, or of some 800 characters, as "[Pasted text #1
// +8 lines]", and tells the model that it is pasted: the user could not read what
// they had said, and it was not said by them. So what is quoted is one paste, and
// their words are others, each short enough to be shown. All are in one write, as a
// single one was. They are not typed: a tab, a backslash or vim's keys would do
// something.
//
// The words are marked where the message is put together (page-comment.js), as only
// there is it known which they are: a quoted line may look like a comment. The two
// marks are control characters, which neither a terminal's rows nor the text taken
// from a page (clean) can have. The main process takes them out as it writes.

const [START, END] = ['\x0e', '\x0f'];
const MARKS = /[\x0e\x0f]/g;
const MARKED = /\x0e([^\x0e\x0f]*)\x0f/;
const MOST_BREAKS = 2;
const MOST_LETTERS = 500;

const plain = (message) => String(message == null ? '' : message).replace(MARKS, '');
const own = (words) => START + plain(words) + END;
const firstOwn = (message) => (MARKED.exec(String(message || '')) || ['', ''])[1].trim();

// Claude Code puts in the prompt the file that an @ at the start of a word names, before
// the agent has the message, whatever that says of where the text is from. So where
// AgentTerm quotes something, such an @ has a backslash in front (tried with 2.1.358; an
// invisible character does not do). In the user's own words it names a file, as they
// typed it.
const namesNoFile = (text) => text.replace(/(^|\s)@(?=\S)/g, '$1\\@');
const quotesNoFile = (message) => String(message || '').split(MARKED)
  .map((part, at) => (at % 2 ? own(part) : namesNoFile(part))).join('');

function shortPieces(text) {
  const pieces = [''];
  let letters = 0;
  let breaks = 0;
  for (const letter of text) {
    if (letters === MOST_LETTERS || (letter === '\n' && breaks === MOST_BREAKS)) {
      pieces.push('');
      letters = breaks = 0;
    }
    pieces[pieces.length - 1] += letter;
    letters += 1;
    if (letter === '\n') breaks += 1;
  }
  return pieces;
}

// The message as the pastes it goes in. The line breaks around the words are with
// them: in the paste before, they would be out of sight.
function pastesOf(message) {
  const parts = String(message || '').split(MARKED); // what is quoted and the words, in turn
  return parts.flatMap((part, at) => {
    if (at % 2) return shortPieces(`${/\n$/.test(parts[at - 1]) ? '\n' : ''}${part}${/^\n/.test(parts[at + 1]) ? '\n' : ''}`);
    return [plain(part.slice(at && part.startsWith('\n') ? 1 : 0, at < parts.length - 1 && part.endsWith('\n') ? -1 : undefined))];
  }).filter(Boolean);
}

module.exports = { own, plain, firstOwn, namesNoFile, quotesNoFile, pastesOf };
