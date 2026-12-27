// What the window shows where its terminal is while a Chrome panel has it: that
// it is there, the way to its tab and the way to have it back. It lies on the terminal and under
// the viewers' bands, so a document or a review opened from the panel is read
// here as before. Beside one the terminal's place is in the view, over this: the
// dock covers its sides, and has the words from here (terminal-dock.js, away).
// Where a view leaves the terminal no place in sight (a document's pages, an
// image), or too little for them, the session's bar has them, which is over every
// view (chrome-bar.js).

const SAID = 'This terminal is in Chrome';
const WAYS = [['toTab', 'Go to tab'], ['takeBack', 'Take back']];
const STYLE_ID = 'at-panel-cover-style';
const LOOK_MS = 200;
const ROOM = 10; // over the words and under them, at the least

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    /* Over all that is in the terminal, whose scrollbar xterm.css has at 11. */
    .at-panel-cover {
      position: fixed; inset: var(--at-view-top, 0px) 0 0 0; z-index: 12; box-sizing: border-box;
      display: flex; align-items: center; justify-content: center; background: #0c0c0c;
    }
    .at-panel-words {
      display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 0 12px;
      color: #4b5563; font: 15px system-ui, -apple-system, "Segoe UI", sans-serif; text-align: center;
    }
    .at-panel-ways { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
    .at-panel-words button {
      font: inherit; color: #1f2937; background: #f6f8fa; border: 1px solid rgba(15, 23, 42, 0.22);
      border-radius: 6px; padding: 7px 16px; cursor: pointer; white-space: nowrap;
    }
    .at-panel-words button:hover { background: #ffffff; }
    .at-panel-cover .at-panel-words { color: #9aa0a6; }
    .at-panel-cover .at-panel-words button { color: #e8eaed; background: #26282c; border-color: #3c4043; }
    .at-panel-cover .at-panel-words button:hover { background: #303338; }
  `;
  document.head.appendChild(style);
}

// ways: what each of WAYS does. top: where the terminal at home begins to be in sight, under a band. hidden(on):
// no way back is in sight in the terminal's place, or one is again. Looked at while
// the terminal is away, not told: a view comes and goes in many ways.
function createPanelCover({ ways, top = () => 0, hidden = () => {} }) {
  let el = null;
  let timer = 0;
  let isHidden = false;
  const inSight = () => [...document.querySelectorAll('.at-panel-words button')].some((button) => {
    const box = button.getBoundingClientRect();
    const over = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !!over && button.contains(over);
  });
  // True while the words are in sight in the terminal's place, so it is too once back.
  const look = () => {
    if (el) {
      const box = el.getBoundingClientRect();
      const under = Math.max(0, Math.round(top() - box.top));
      el.style.paddingTop = `${under}px`;
      const [said] = el.children;
      said.style.visibility = box.height - under >= said.offsetHeight + 2 * ROOM ? '' : 'hidden';
    }
    const seen = !!el && inSight();
    const now = !!el && !seen;
    if (now !== isHidden) {
      isHidden = now;
      hidden(now);
    }
    return seen;
  };
  function words() {
    ensureStyles();
    const box = document.createElement('div');
    box.className = 'at-panel-words';
    const said = document.createElement('div');
    said.textContent = SAID;
    const row = document.createElement('div');
    row.className = 'at-panel-ways';
    for (const [way, label] of WAYS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', ways[way]);
      row.append(button);
    }
    box.append(said, row);
    return box;
  }
  return {
    words,
    show(on) {
      if (on && !el) {
        el = document.createElement('div');
        el.className = 'at-panel-cover';
        el.append(words());
        document.body.appendChild(el);
        timer = setInterval(look, LOOK_MS);
      } else if (!on && el) {
        clearInterval(timer);
        el.remove();
        el = null;
      }
    },
    look,
  };
}

module.exports = { createPanelCover, SAID, WAYS };
