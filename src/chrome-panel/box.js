// The box a comment on a web page is written in: the terminal's own composer, in
// a frame over the page (page.js). The panel has what is written at each change,
// so it is kept whatever becomes of the page. Its words name the agent, which the
// terminal's own need not: a site may have a Comment and a Send too.

import { createComposer, toPromptAction } from '../comment-ui';

const port = chrome.runtime.connect({ name: `agent-term-box ${location.hash.slice(1)}` });

const refusal = document.createElement('div'); // why it was not sent
refusal.id = 'refusal';
refusal.setAttribute('role', 'alert');

let composer = null;
let dark = true; // as the panel is (theme.js)
function look() {
  document.documentElement.classList.toggle('light', !dark);
  if (composer) composer.root.classList.toggle('cu-dark', dark);
}

// What the user types is for the box, from when it opens. The page gives the frame the
// keyboard, but on a page with much in it Chrome can take it back as the frame loads,
// and a site can keep a frame from taking it by itself: the page is asked again. And
// a site may take it for a field of its own just then. Later it is the user who goes
// elsewhere.
const OPENING_MS = 1500;
function keepKeyboard({ focus, textarea }) {
  const openedAt = Date.now();
  const take = () => {
    if (document.activeElement === document.body) focus();
    if (document.hasFocus() || Date.now() - openedAt > OPENING_MS) return;
    port.postMessage({ type: 'keyboard' });
    setTimeout(take, 100);
  };
  addEventListener('focus', take);
  textarea.addEventListener('blur', () => setTimeout(take, 0));
  take();
}

function open(others) {
  const send = (toPrompt) => {
    if (!others && !composer.textarea.value.trim()) return;
    composer.primaryButton.disabled = true;
    refusal.remove();
    port.postMessage({ type: 'send', toPrompt });
  };
  const composer = createComposer({
    theme: dark ? 'dark' : 'light',
    placeholder: 'Comment to the agent...',
    rows: 3,
    onCancel: () => port.postMessage({ type: 'drop' }),
    onInput: ({ textarea }) => { refusal.remove(); port.postMessage({ type: 'text', text: textarea.value }); },
    actions: [
      { label: 'Discard', onClick: () => port.postMessage({ type: 'drop' }) },
      { label: others ? `Send all ${others + 1} to agent` : 'Send to agent', primary: true, title: 'Enter', onClick: () => { if (!composer.primaryButton.disabled) send(false); } },
      toPromptAction(() => { if (!composer.primaryButton.disabled) send(true); }),
    ],
  });
  document.body.append(composer.root);
  keepKeyboard(composer);
  new ResizeObserver(() => port.postMessage({ type: 'size', height: Math.ceil(document.body.getBoundingClientRect().height) })).observe(composer.root);
  return composer;
}

port.onMessage.addListener(({ type, others, why, ...now }) => {
  if (type === 'open' || type === 'look') { dark = now.dark; look(); }
  if (type === 'open' && !composer) composer = open(others);
  else if (type === 'unsent' && composer) {
    composer.primaryButton.disabled = false;
    refusal.textContent = why;
    if (why) composer.root.append(refusal);
  }
});
