// What waits to be sent, in a bar (src/waiting-bar.js): the one piece the
// terminal's bar, a document's, a review's and the views' have.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
global.window = dom.window;
global.document = dom.window.document;
let width = 1600;
Object.defineProperty(dom.window, 'innerWidth', { get: () => width });

const { countsOnTerminal, createWaiting, waitingWords, unsentCount } = require('../src/waiting-bar');
const { placeOver } = require('../src/terminal-row');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const calls = [];
  let settleSend = null;
  let open = 0;
  const bar = createWaiting({
    onNext: () => calls.push('next'),
    onSend: ({ toPrompt }) => { calls.push(toPrompt ? 'prompt' : 'send'); return new Promise((resolve) => { settleSend = resolve; }); },
    onDiscard: () => calls.push('discard'),
    discards: () => open,
  });
  document.body.append(bar.el);
  const [count, send, toPrompt, discard] = bar.el.querySelectorAll('button');
  const shown = () => [...bar.el.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent);

  check('with nothing waiting there is no bar', bar.el.hidden);
  bar.set({ comments: 2, edits: 1, terminal: 1 });
  check('it says what waits, and offers all three', shown().join() === '2 comments · 1 edit · 1 on the terminal,Send,To prompt,Discard' && !bar.el.hidden, shown());
  count.click();
  check('the count goes to the next one', calls.join() === 'next', calls);

  send.click(); send.click(); toPrompt.click();
  check('a double click sends once, and nothing else goes meanwhile', calls.join() === 'next,send' && send.disabled && toPrompt.disabled, calls);
  settleSend(); await sleep(450);
  check('and it can send again after', !send.disabled && !toPrompt.disabled);
  toPrompt.click(); settleSend(); await sleep(450);
  check('To prompt says so', calls.at(-1) === 'prompt', calls);

  calls.length = 0;
  discard.click();
  check('Discard asks first when it would take back more than one', !calls.length && discard.textContent === 'Discard all 4?', discard.textContent);
  discard.click();
  check('the second press of a double click is no answer', !calls.length && discard.textContent === 'Discard all 4?');
  bar.set({ comments: 2, edits: 1, terminal: 1 });
  check('the same said again leaves the question', discard.textContent === 'Discard all 4?');
  bar.set({ comments: 3, edits: 1, terminal: 1 });
  check('it does not hold for others', discard.textContent === 'Discard');
  discard.click(); await sleep(450); discard.click();
  check('a second press discards', calls.join() === 'discard' && discard.textContent === 'Discard', calls);

  calls.length = 0;
  bar.set({ comments: 1 });
  discard.click();
  check('one goes at once', calls.join() === 'discard' && shown()[0] === '1 comment', calls);
  open = 2; // it, and the words in an open composer
  discard.click();
  check('but not with words that were not counted', discard.textContent === 'Discard all 2?' && calls.length === 1, discard.textContent);
  open = 0;

  const there = { count: 2, can: 2, name: 'notes.md' };
  bar.set({ comments: 1 }, { elsewhere: there });
  check('what waits in a document out of sight is counted with its name', shown().join() === '1 comment · 2 in notes.md,Send,To prompt,Discard', shown());
  bar.set({}, { elsewhere: there });
  check('and by itself', shown().join() === '2 in notes.md,Send,To prompt,Discard', shown());
  bar.set({}, { elsewhere: { count: 2, can: 0, name: 'the review' } });
  check('though nothing of it can be taken back', shown()[0] === '2 in the review' && discard.disabled, shown());
  bar.set({}, { elsewhere: { count: 0, can: 0, name: '' } });
  check('nothing anywhere is no bar', bar.el.hidden, shown());
  bar.set({ comments: 1 }, { can: 0 });
  check('what the agent has already can be sent again, not discarded', shown().join() === '1 comment,Send,To prompt,Discard' && discard.disabled && /agent has/.test(discard.title), discard.title);
  bar.set({ comments: 1 }, { next: '' });
  check('a count that leads nowhere is no button', count.disabled && !discard.disabled);

  const all = { confirmed: 1, comments: 12, edits: 3, replies: 2, ...countsOnTerminal({ comments: 5, pages: 1 }) };
  bar.set(all);
  const words = waitingWords(all).join(' · ');
  check('in a narrow bar the kinds give way to how many', count.textContent === '23 waiting' && count.title.startsWith(words), [count.textContent, count.title]);
  width = 2560;
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  check('and are back in a wide one', count.textContent === words && !count.title.includes(words), count.textContent);
  check('a comment on a web page is said apart from the terminal\'s', words.endsWith('4 on the terminal · 1 on a web page') && unsentCount(all) === 23, words);

  // The terminal's own, over whole rows (src/terminal-row.js), under a title bar
  // of 42 and a gap of 6.
  const over = (top, cell, height = 800) => placeOver({ top, first: 42, grid: { top: 48, bottom: 48 + height, cell } });
  const is = (at, top, bottom, rows) => JSON.stringify(at) === JSON.stringify({ top, bottom, rows });
  check('it covers one row, with the gap over it', is(over(42, 19), 42, 67, 1), over(42, 19));
  check('of small text as many as it needs, whole', is(over(42, 10), 42, 68, 2), over(42, 10));
  check('of large text one', is(over(42, 34), 42, 82, 1), over(42, 34));
  check('below a notice or an image, down to the end of a row', is(over(90, 19), 90, 124, 4), over(90, 19));
  check('with no row left below, it is over what covers them', is(over(840, 19), 42, 66, 0), over(840, 19));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
run();
