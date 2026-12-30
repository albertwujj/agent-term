// What the window shows where its terminal is while a Chrome panel has it: that
// it is there, its tabs by name, each the way to it, and the way to have it back. It lies on the terminal and under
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

// Its tabs by title and site, and those of one title by what else tells them apart: the
// path, with the site where that is not the same.
function tabRows(tabs) {
  const parts = ({ url }) => { try { return /^https?:/.test(url) ? new URL(url) : null; } catch { return null; } };
  const site = ({ host }) => host.replace(/^www\./, '');
  return tabs.map((tab) => {
    const same = tabs.filter(({ title }) => title === tab.title);
    const at = parts(tab);
    const apart = same.length > 1;
    if (!at || !apart) return { ...tab, where: at ? site(at) : '', apart: false };
    const oneSite = same.every((one) => parts(one)?.host === at.host);
    return { ...tab, where: `${oneSite ? '' : site(at)}${at.pathname}${at.search}${at.hash}`, apart };
  });
}

// For a page with no icon, or none that can be had.
const GLOBE = '<svg viewBox="0 0 16 16" fill="none" stroke="#5f6368" stroke-width="1.2"><circle cx="8" cy="8" r="6.2"/><ellipse cx="8" cy="8" rx="2.7" ry="6.2"/><path d="M1.8 8h12.4"/></svg>';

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
      box-sizing: border-box; max-width: 100%; max-height: calc(100% - ${2 * ROOM}px);
    }
    .at-panel-words > * { flex-shrink: 0; }
    .at-panel-ways { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
    /* Two rows and a half are in sight at the least, so that more are seen to be there. */
    .at-panel-tabs {
      display: flex; flex-direction: column; gap: 2px; max-width: min(100%, 40em);
      flex-shrink: 1; min-height: min(6.5em, var(--at-tabs-rows) * 2.7em); overflow-y: auto; box-sizing: border-box; padding: 2px;
    }
    .at-panel-words button:focus-visible { outline: 2px solid #4c8dff; outline-offset: 0; }
    .at-panel-words button {
      font: inherit; color: #1f2937; background: #f6f8fa; border: 1px solid rgba(15, 23, 42, 0.22);
      border-radius: 6px; padding: 7px 16px; cursor: pointer; white-space: nowrap;
    }
    .at-panel-words button:hover { background: #ffffff; }
    .at-panel-cover .at-panel-words { color: #9aa0a6; }
    .at-panel-cover .at-panel-words button { color: #e8eaed; background: #26282c; border-color: #3c4043; }
    .at-panel-cover .at-panel-words button:hover { background: #303338; }
    /* A tab is a page's icon and name on the ground itself: in a box it is a field to type in. */
    .at-panel-words .at-panel-tabs button, .at-panel-cover .at-panel-words .at-panel-tabs button {
      display: flex; align-items: center; gap: 10px; flex-shrink: 0; text-align: left;
      background: none; border: none; border-radius: 8px; padding: 8px 14px;
    }
    .at-panel-words .at-panel-tabs button:hover { background: rgba(15, 23, 42, 0.08); }
    .at-panel-cover .at-panel-words .at-panel-tabs button:hover { background: rgba(255, 255, 255, 0.1); }
    /* The one Enter goes to, marked also where the pointer put the keyboard on it. */
    .at-panel-words .at-panel-tabs button:focus { background: rgba(15, 23, 42, 0.08); outline: none; }
    .at-panel-cover .at-panel-words .at-panel-tabs button:focus { background: rgba(255, 255, 255, 0.1); outline: none; }
    .at-panel-tabs span { overflow: hidden; text-overflow: ellipsis; }
    /* Many icons are see-through, and dark or light as for a tab of the other shade. */
    .at-panel-tabs .icon {
      flex: none; box-sizing: border-box; width: 22px; height: 22px; padding: 3px; border-radius: 5px; background: #f1f3f4;
    }
    .at-panel-tabs .icon.pale { background: #3c4043; }
    .at-panel-tabs .icon > * { display: block; width: 16px; height: 16px; }
    .at-panel-tabs .title { flex: 0 1 auto; }
    .at-panel-tabs .where { flex: 0 1000 auto; min-width: 6em; font-size: 13px; opacity: 0.65; }
    .at-panel-tabs .where.apart { flex-shrink: 1; }
    .at-panel-tabs .last { flex: none; margin-left: auto; padding-left: 14px; font-size: 13px; opacity: 0.65; }
    .at-panel-tabs button::after { content: '↵'; flex: none; font-size: 13px; opacity: 0; }
    .at-panel-tabs button:focus::after { opacity: 0.65; }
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
  let tabs = [];
  const boxes = new Set(); // the words, wherever they are now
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
      const needs = Math.max(said.offsetHeight, said.scrollHeight);
      said.style.visibility = box.height - under >= needs + 2 * ROOM ? '' : 'hidden';
    }
    const seen = !!el && inSight();
    const now = !!el && !seen;
    if (now !== isHidden) {
      isHidden = now;
      hidden(now);
    }
    return seen;
  };
  function press(to, onPress, ...content) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.to = to;
    button.append(...content);
    button.addEventListener('click', onPress);
    return button;
  }
  function part(name, text) {
    const span = document.createElement('span');
    span.className = name;
    span.textContent = text;
    return span;
  }
  function iconOf(icon, pale) {
    const tile = part(icon && pale ? 'icon pale' : 'icon', '');
    if (icon) {
      const image = document.createElement('img');
      image.src = icon;
      image.alt = '';
      tile.append(image);
    } else tile.innerHTML = GLOBE;
    return tile;
  }
  const firstRow = (box) => box.querySelector('.at-panel-tabs button');
  function fill(box) {
    const had = box.contains(document.activeElement) ? document.activeElement : null;
    const hadFirst = !!had && had === firstRow(box);
    const said = document.createElement('div');
    said.textContent = SAID;
    const row = document.createElement('div');
    row.className = 'at-panel-ways';
    // Until its tabs are known, a button for the one in front last.
    for (const [way, label] of WAYS) if (!tabs.length || way !== 'toTab') row.append(press(way, () => ways[way](), label));
    const list = document.createElement('div');
    list.className = 'at-panel-tabs';
    list.style.setProperty('--at-tabs-rows', tabs.length);
    tabRows(tabs).forEach(({ id, title, url, icon, pale, where, apart }, index) => {
      const button = press(id, () => ways.toTab(id), iconOf(icon, pale), part('title', title));
      button.title = url;
      if (where) button.append(part(apart ? 'where apart' : 'where', where));
      if (!index && tabs.length > 1) button.append(part('last', 'Last used'));
      list.append(button);
    });
    box.replaceChildren(said, ...(tabs.length ? [list] : []), row);
    // The selection stays with its tab, wherever that is now. On the tab in front last, it
    // is on the one that is so now.
    if (had) ((!hadFirst && [...box.querySelectorAll('button')].find((one) => one.dataset.to === had.dataset.to)) || box.querySelector('button')).focus({ preventScroll: true });
  }
  function words() {
    ensureStyles();
    const box = document.createElement('div');
    box.className = 'at-panel-words';
    fill(box);
    boxes.add(box);
    return box;
  }
  const inPlace = () => {
    for (const box of boxes) if (!box.isConnected) boxes.delete(box);
    return [...boxes];
  };
  return {
    words,
    // Its tabs, { id, title, url, icon, pale }, the one in front last first. pale: its icon is a light one.
    setTabs(now) {
      if (JSON.stringify(now) === JSON.stringify(tabs)) return;
      tabs = now;
      inPlace().forEach(fill);
      look();
    },
    // The user came to the window: the keyboard goes to the tab in front last, unless it is
    // with something other than this, and Enter goes there. The window does not go by itself. It did, after a
    // moment, and with macOS sliding to it and back again nobody knew where they were.
    focusTab() {
      const at = document.activeElement;
      if (!tabs.length || !inSight() || (at && at !== document.body && !at.closest('.at-panel-words'))) return;
      const first = inPlace().map(firstRow).find((one) => one && one.checkVisibility({ visibilityProperty: true }));
      if (first) first.focus({ preventScroll: true });
    },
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

module.exports = { createPanelCover, tabRows, SAID, WAYS };
