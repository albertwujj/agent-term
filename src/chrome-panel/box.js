// The box a comment on a web page is written in: the terminal's own composer, in
// a frame over the page (page.js). The panel has what is written at each change,
// so it is kept whatever becomes of the page.

import { createComposer, toPromptAction } from '../comment-ui';

const port = chrome.runtime.connect({ name: `agent-term-box ${location.hash.slice(1)}` });

const refusal = document.createElement('div'); // why it was not sent
refusal.id = 'refusal';
refusal.setAttribute('role', 'alert');

function open(others) {
  const send = (toPrompt) => {
    if (!others && !composer.textarea.value.trim()) return;
    composer.primaryButton.disabled = true;
    refusal.remove();
    port.postMessage({ type: 'send', toPrompt });
  };
  const composer = createComposer({
    theme: 'dark',
    placeholder: 'Comment...',
    rows: 3,
    onCancel: () => port.postMessage({ type: 'drop' }),
    onInput: ({ textarea }) => { refusal.remove(); port.postMessage({ type: 'text', text: textarea.value }); },
    actions: [
      { label: 'Discard', onClick: () => port.postMessage({ type: 'drop' }) },
      { label: others ? `Send all (${others + 1})` : 'Send', primary: true, title: 'Enter', onClick: () => { if (!composer.primaryButton.disabled) send(false); } },
      toPromptAction(() => { if (!composer.primaryButton.disabled) send(true); }),
    ],
  });
  document.body.append(composer.root);
  composer.focus();
  new ResizeObserver(() => port.postMessage({ type: 'size', height: composer.root.offsetHeight })).observe(composer.root);
  return composer;
}

let composer = null;
port.onMessage.addListener(({ type, others, why }) => {
  if (type === 'open' && !composer) composer = open(others);
  else if (type === 'unsent' && composer) {
    composer.primaryButton.disabled = false;
    refusal.textContent = why;
    if (why) composer.root.append(refusal);
  }
});
