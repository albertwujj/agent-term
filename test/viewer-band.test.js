const assert = require('assert');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
Object.defineProperty(window, 'innerHeight', {
  configurable: true,
  value: 1000,
});

const { createViewerBand, userIsTyping, setTypingProbe, setUserAway, userIsAway } = require('../src/viewer-band');
const { createUnseenTracker, elementIsShown } = require('../src/viewer-updates');

// Host-held baselines survive guest reloads; visibility never implies a reveal.
{
  let lit = false;
  const updates = createUnseenTracker((on) => { lit = on; });
  const a = { key: 'a', shown: true }, b = { key: 'b', shown: true };
  updates.update('doc', [a], false);
  assert.ok(!lit, 'the first read is a baseline');
  updates.update('doc', [a, b], false);
  assert.ok(lit, 'a hidden update lights the handle even with guest-visible rects');
  updates.update('doc', [a, b], false);
  assert.ok(lit, 'reloads and repeat snapshots do not consume an unseen update');
  updates.update('doc', [a, { ...b, shown: false }], true);
  assert.ok(lit, 'opening on another page leaves the update unseen');
  updates.update('doc', [a, b], true);
  assert.ok(!lit, 'displaying the update clears it');
  updates.update('threads', [], true);
  updates.update('threads', [{ key: 'agent reply', shown: false }], true);
  updates.update('doc', [a], true, { deletions: true });
  assert.ok(lit, 'a visible document update does not consume a folded reply');
  updates.update('threads', [{ key: 'agent reply', shown: true }], true);
  assert.ok(!lit, 'displaying the reply clears the last update');
  updates.update('doc', [], false);
  updates.reset();
  updates.update('doc', [b], false);
  assert.ok(!lit, 'a different document starts from a fresh baseline');

  const clip = { top: 0, bottom: 100, left: 0, right: 100 };
  const el = (rects) => ({ getClientRects: () => rects });
  assert.ok(!elementIsShown(el([]), clip), 'folded content has no visible rect');
  assert.ok(!elementIsShown(el([{ top: 99, bottom: 119, left: 0, right: 30, width: 30, height: 20 }]), clip),
    'a one-pixel sliver does not count as displayed');
  assert.ok(elementIsShown(el([{ top: 80, bottom: 100, left: 0, right: 30, width: 30, height: 20 }]), clip));
}

const band = createViewerBand({ name: 'test', reachAbove: true });
band.open();
band.toggleFullSize(); // the split view, by the size chord
band.setUnseen(true);
band.hide();
band.show();
assert.ok(band.shell.classList.contains('vb-unseen'), 'moves alone do not acknowledge content');
band.setUnseen(false);
// What the bar says of what is behind it: the agent's content unseen, the
// user's own unsent (the handle flashes slowly for the second, rolled up).
band.setUnsent(true);
assert.ok(band.shell.classList.contains('vb-unsent') && band.bar.getAttribute('aria-description') === 'Unsent changes', 'a viewer says something waits to be sent');
band.setUnseen(true);
assert.equal(band.bar.getAttribute('aria-description'), 'Unseen updates, Unsent changes', 'the bar says both when both are so');
band.setUnseen(false);
assert.equal(band.bar.getAttribute('aria-description'), 'Unsent changes', 'and each alone when the other is over');
band.setUnsent(false);
assert.ok(!band.shell.classList.contains('vb-unsent') && !band.bar.hasAttribute('aria-description'), 'sent, it says nothing');
{
  const css = document.getElementById('viewer-band-style').textContent;
  assert.match(css, /\.vb-shell\.hidden\.vb-unsent \.vb-bar:not\(:hover\) \{ animation: vb-unsent-bar \d+ms ease-in-out infinite; \}/,
    'the flash is the rolled-up handle\'s alone, and goes on until it is told otherwise');
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.vb-shell\.hidden\.vb-unsent \.vb-bar:not\(:hover\) \{\s*animation: none;/, 'at rest where motion is not wanted');
}
band.toggleFullSize(); // back to the split for the gesture tests

(async () => {
const { shell, bar } = band;
// jsdom lays nothing out, so the bar sits where we say. TOP and BOTTOM are
// its two halves, which act the same.
bar.getBoundingClientRect = () => ({ top: 600, bottom: 626, height: 26, left: 0, right: 800, width: 800 });
const TOP = 605;
const BOTTOM = 620;
const clickBar = (y) => bar.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, clientY: y }));
const hoverBar = (y) => bar.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientY: y }));
// Cmd-click on macOS, Ctrl-click elsewhere (either key is taken); the hint
// names the platform's own.
const MOD_CLICK = /Mac/i.test((globalThis.navigator && globalThis.navigator.platform) || '') ? '⌘-click' : 'Ctrl-click';
const modClickBar = (y) => bar.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, clientY: y, ctrlKey: true }));
// Clicks act at once; this only lets a step's own settling run out.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const goldenHeight = shell.style.getPropertyValue('--vb-open-h');
assert.ok(shell.classList.contains('open'));
assert.ok(!shell.classList.contains('vb-full'));

// The bar's two gestures are the same wherever it is: a click leaves for the
// terminal alone, and a modifier-click is the band's own page, at the split
// and from the split at full. Hover lightens it and names both, a beat after the
// pointer arrives. Nothing hangs off the bar into the terminal; the
// terminal's own click is the host's.
const hint = () => {
  const el = bar.querySelector('.vb-hover-hint.on');
  return el ? el.textContent : '';
};
hoverBar(BOTTOM);
assert.ok(bar.classList.contains('vb-hot'), 'hover lightens the bar');
assert.ok(!document.querySelector('.vb-bar-lean, .vb-reach-below'), 'no band hangs off the bar');
assert.strictEqual(hint(), '', 'the hint waits a beat');
await new Promise((resolve) => setTimeout(resolve, 200));
assert.strictEqual(hint(), `Click: terminal only · ${MOD_CLICK}: full size`, 'the hint names each gesture and where it goes');
modClickBar(BOTTOM);
const fullHeight = shell.style.getPropertyValue('--vb-open-h');
assert.ok(shell.classList.contains('vb-full'), 'at golden the modifier is the page at full, wherever the bar is pressed');
assert.ok(parseFloat(fullHeight) > parseFloat(goldenHeight));
assert.ok(!bar.classList.contains('vb-hot'), 'a step drops the hover');
assert.strictEqual(parseFloat(fullHeight), window.innerHeight - shell.offsetTop, "at full the band runs to the window's bottom edge");
hoverBar(BOTTOM);
await new Promise((resolve) => setTimeout(resolve, 200));
assert.strictEqual(hint(), `Click: terminal only · ${MOD_CLICK}: split view`, 'at full the bar names both clicks');

// A click at full rolls the band up, and one on the handle is the reveal.
// The modifier at full is the split, and pressed again the page at full.
clickBar(BOTTOM);
assert.ok(shell.classList.contains('hidden'), 'a click at full rolls the band up, at once');
hoverBar(TOP);
await new Promise((resolve) => setTimeout(resolve, 200));
assert.strictEqual(hint(), `Click: full size · ${MOD_CLICK}: split view`, 'the handle names where each click goes');
clickBar(TOP);
await settle();
assert.ok(shell.classList.contains('vb-full'), 'a click on the handle opens it full');
modClickBar(TOP);
assert.ok(shell.classList.contains('open') && !shell.classList.contains('vb-full'), 'a modifier-click at full lands on golden');
clickBar(TOP);
assert.ok(shell.classList.contains('hidden'), 'at golden a click rolls the band up, as at full');
modClickBar(TOP);
await settle();
assert.ok(shell.classList.contains('open') && !shell.classList.contains('vb-full'), 'a modifier-click on the handle is the split');
modClickBar(TOP);
assert.ok(shell.classList.contains('open') && shell.classList.contains('vb-full'), 'and again, the page at full');
modClickBar(TOP);
assert.ok(shell.classList.contains('open') && !shell.classList.contains('vb-full'), 'and once more, the split');
// At golden, for a viewer whose page ends in an empty margin, a strip of it
// above the bar joins the bar.
const reachAbove = () => document.querySelector('.vb-reach-above.on');
assert.ok(reachAbove() && reachAbove().style.height === '20px', 'at golden the bar reaches 20px up');
reachAbove().dispatchEvent(new window.PointerEvent('pointerenter'));
assert.ok(bar.classList.contains('vb-hot'), 'the reach lights the bar');
reachAbove().dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await settle();
assert.ok(shell.classList.contains('hidden'), 'a click there rolls the band up, as one on the bar does');
assert.ok(!reachAbove(), 'nor does it reach from the rolled-up handle');
clickBar(TOP);
await settle();
assert.ok(shell.classList.contains('vb-full'));
assert.ok(!reachAbove(), "at full the bar does not reach: it is at the window's edge");

band.hide();
assert.ok(shell.classList.contains('hidden'));
assert.ok(!shell.classList.contains('vb-full'));

band.show();
assert.ok(shell.classList.contains('open'));
assert.ok(shell.classList.contains('vb-full'), 'a reveal lands full');
assert.ok(band.isFull(), 'isFull reports the open-at-full state');

// The size chord is the modifier-click: golden⇄full while open; from the
// hidden handle it reveals at the split.
band.toggleFullSize();
assert.ok(!shell.classList.contains('vb-full'), 'size toggle from full is golden');
assert.ok(shell.classList.contains('open'));
assert.strictEqual(shell.style.getPropertyValue('--vb-open-h'), goldenHeight);
assert.ok(!band.isFull(), 'golden is not full');

band.toggleFullSize();
assert.ok(shell.classList.contains('vb-full'), 'size toggle from golden is full');
assert.ok(shell.classList.contains('open'));

band.toggleFullSize();
band.toggle();
assert.ok(shell.classList.contains('hidden'), 'toggle from open is the handle');
band.toggle();
assert.ok(shell.classList.contains('open'), 'toggle from the handle reopens');
assert.ok(shell.classList.contains('vb-full'), 'at full: golden is never where the band rests');

band.hide();
assert.ok(!band.isFull(), 'the handle is not full even before the size reset lands');
band.toggleFullSize();
assert.ok(shell.classList.contains('open') && !shell.classList.contains('vb-full'),
  'size toggle from the handle reveals at the split');

// A click on the bar rolls it up; the handle brings it back, full.
clickBar(TOP);
await settle();
assert.ok(shell.classList.contains('hidden'));
clickBar(TOP);
await settle();
assert.ok(shell.classList.contains('vb-full'));
band.toggleFullSize(); // golden, by the size chord

// A step moves the bar out from under the pointer, so a click elsewhere right
// after it (the rest of a habitual double-click) is swallowed, not delivered.
{
  const target = document.createElement('div');
  document.body.appendChild(target);
  let clicks = 0;
  target.addEventListener('click', () => { clicks += 1; });
  clickBar(TOP);
  assert.ok(shell.classList.contains('hidden'), 'the click rolled the split up');
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.strictEqual(clicks, 0, 'a click just after a step is swallowed');
  band.toggleFullSize(); // golden again, by the size chord, for what follows
  assert.ok(shell.classList.contains('open') && !shell.classList.contains('vb-full'));
  target.remove();
}

// Esc rolls up an open band — but yields while a modal overlay is up, so the
// modal (viewer selector, path chooser, session picker) can close itself.
const pressEsc = () => document.dispatchEvent(new window.KeyboardEvent('keydown', {
  key: 'Escape',
  bubbles: true,
  cancelable: true,
}));

const modal = document.createElement('div');
modal.className = 'at-modal-overlay';
document.body.appendChild(modal);
pressEsc();
assert.ok(shell.classList.contains('open'), 'Esc must not hide the band under a modal');

modal.remove();
pressEsc();
assert.ok(shell.classList.contains('hidden'), 'Esc hides the band once the modal is gone');

// Every reveal lands full: a fresh open, a show from the handle, an open
// after a close. A page opened over the split keeps it.
const fullBand = createViewerBand({ name: 'fulltest', escToHide: false });
fullBand.open();
assert.ok(fullBand.isFull(), 'a band opens at full');

fullBand.toggleFullSize();
assert.ok(!fullBand.isFull(), 'size toggle drops to golden');
assert.ok(fullBand.shell.classList.contains('open'));
fullBand.open();
assert.ok(fullBand.shell.classList.contains('open') && !fullBand.isFull(), 'a page opened over the split keeps it');

fullBand.hide();
fullBand.show();
assert.ok(fullBand.isFull(), 'a reveal after hide is full');

fullBand.toggleFullSize();
fullBand.close();
fullBand.open();
assert.ok(fullBand.isFull(), 'a fresh open after close is full');
fullBand.close();

// A viewer with a view of its own over the band's page (the three columns):
// a reveal is for that view, and the viewer's hook puts it up. The modifier
// and the size chord are the band's own page, and the hook is told so. The
// handle's hint names both views.
{
  const shows = [];
  const viewBand = createViewerBand({
    name: 'views',
    escToHide: false,
    viewNames: () => ({ first: 'three columns', pages: 'two columns' }),
    onShow: (how) => { shows.push(how.pages); },
  });
  viewBand.open();
  viewBand.hide();
  const viewBar = viewBand.bar;
  viewBar.getBoundingClientRect = () => ({ top: 0, bottom: 26, height: 26, left: 0, right: 800, width: 800 });
  const press = (init) => viewBar.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, clientY: 10, ...init }));
  const viewHint = () => {
    const el = viewBar.querySelector('.vb-hover-hint.on');
    return el ? el.textContent : '';
  };
  viewBar.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientY: 10 }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.strictEqual(viewHint(), `Click: three columns · ${MOD_CLICK}: split view`, 'the handle names the view each click goes to');
  press();
  await settle();
  assert.deepStrictEqual(shows, [false], "a click on the handle is a reveal for the viewer's view");
  assert.ok(viewBand.isFull());
  viewBar.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientY: 10 }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.strictEqual(viewHint(), `Click: terminal only · ${MOD_CLICK}: split view`, 'at full the modifier is the split');
  viewBand.hide();
  press({ metaKey: true });
  await settle();
  assert.deepStrictEqual(shows, [false, true], "a modifier-click on the handle is a reveal for the band's page");
  assert.ok(viewBand.isOpen() && !viewBand.isFull(), 'at the split');
  viewBand.hide();
  viewBand.toggleFullSize();
  assert.deepStrictEqual(shows, [false, true, true], 'the size chord from the handle is the page too');
  assert.ok(viewBand.isOpen() && !viewBand.isFull(), 'at the split, as the modifier is');
  viewBar.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientY: 10 }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.strictEqual(viewHint(), `Click: terminal only · ${MOD_CLICK}: two columns`, 'at the split the modifier is the page at full');
  viewBand.toggleFullSize();
  assert.ok(viewBand.isFull(), 'and from the split the page at full');
  viewBand.toggleFullSize();
  assert.ok(viewBand.isOpen() && !viewBand.isFull(), 'and from full the split again');
  // The page at full or at the split, for a viewer that has just left its
  // view over the band for it (its button to the page, the modifier on its
  // bar); nothing to do where the band already is, rolled up or closed.
  viewBand.pagesFull();
  assert.ok(viewBand.isFull(), 'pagesFull takes the split to full');
  viewBand.pagesSplit();
  assert.ok(viewBand.isOpen() && !viewBand.isFull(), 'pagesSplit takes full to the split');
  assert.strictEqual(shows.length, 3, 'with no reveal: the band was open');
  viewBand.hide();
  viewBand.pagesFull();
  viewBand.pagesSplit();
  assert.ok(viewBand.isHidden(), 'neither reveals a rolled-up band');
  // A press on the view's own bar swallows the rest of a double click.
  {
    const target = document.createElement('div');
    document.body.appendChild(target);
    let clicks = 0;
    target.addEventListener('click', () => { clicks += 1; });
    viewBand.stepped();
    target.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.strictEqual(clicks, 0, "a click just after a press on a view's bar is swallowed");
    target.remove();
  }
  viewBand.close();
}

// Leaving the screen hands the keyboard back. A click in the band lands focus
// on its shell (or a bar button, a composer, a webview guest); once the band
// rolls up or closes that element is gone from view, and every key would land
// on it — the window reads as frozen. The band asks the host to focus the
// terminal, and only when it actually held focus.
{
  let focused = 0;
  const focusBand = createViewerBand({ name: 'focus', focusTerminal: () => { focused += 1; } });
  focusBand.open();
  const other = document.createElement('input');
  document.body.appendChild(other);
  other.focus();
  focusBand.hide();
  assert.strictEqual(focused, 0, 'a roll-up with focus elsewhere leaves it alone');
  focusBand.show();
  focusBand.shell.tabIndex = -1;
  focusBand.shell.focus();
  assert.strictEqual(document.activeElement, focusBand.shell);
  focusBand.hide();
  assert.strictEqual(focused, 1, 'a roll-up with focus on the shell hands it to the terminal');
  focusBand.show();
  focusBand.bar.querySelector('button').focus();
  focusBand.close();
  assert.strictEqual(focused, 2, 'a close with focus on a bar button hands it to the terminal');
  assert.ok(!focusBand.shell.classList.contains('vb-full'), 'a closed shell drops the full-size marker');
  assert.ok(!focusBand.shell.classList.contains('open') && !focusBand.shell.classList.contains('hidden'));
  focusBand.open();
  other.focus();
  focusBand.close();
  assert.strictEqual(focused, 2, 'a close with focus elsewhere leaves it alone');
  // No host callback: the band still closes.
  const plain = createViewerBand({ name: 'plain' });
  plain.open();
  plain.shell.tabIndex = -1;
  plain.shell.focus();
  plain.close();
  assert.ok(!plain.isOpen());
}

// The automatic moves. The agent's new content brings the band up full, from
// golden or the handle; a Send moves nothing; the user acting on the terminal
// rolls it up (withdraw). A roll-up by hand holds through the agent's content
// until the user acts on the terminal or brings it back, and nothing moves
// while the user types.
{
  const rt = createViewerBand({ name: 'moves', escToHide: false });
  rt.open();
  rt.userSent();
  assert.ok(rt.isFull(), 'a Send at full leaves the band full');
  rt.toggleFullSize(); // a split by hand
  rt.userSent();
  assert.ok(rt.isOpen() && !rt.isFull(), 'a Send at golden stays there');
  rt.contentArrived();
  assert.ok(rt.isFull(), "the agent's content brings golden up full");
  rt.contentArrived();
  assert.ok(rt.isFull(), 'and leaves full alone');

  // Asking for something that plays out in the terminal (md's runbook clone).
  rt.recede();
  assert.ok(rt.isOpen() && !rt.isFull(), 'recede drops a full band to golden');
  rt.recede();
  assert.ok(rt.isOpen() && !rt.isFull(), 'and leaves golden alone');
  rt.contentArrived();

  rt.toggleFullSize(); // a split by hand, to watch the agent
  rt.contentArrived();
  assert.ok(rt.isFull(), 'a split by hand waits for the content too');

  rt.withdraw(); // the user typed in the terminal
  assert.ok(rt.isHidden(), 'acting on the terminal rolls the band up');
  rt.contentArrived();
  assert.ok(rt.isFull(), 'and the content answering it brings the band up full');

  rt.hide(); // by hand: Esc, the bar, a click on the terminal
  rt.contentArrived();
  assert.ok(rt.isHidden(), 'a roll-up by hand holds through the content');
  rt.withdraw(); // then the user types in the terminal
  rt.contentArrived();
  assert.ok(rt.isFull(), 'until the user acts on the terminal');
  rt.hide();
  rt.show();
  rt.toggleFullSize();
  rt.contentArrived();
  assert.ok(rt.isFull(), 'or brings the band back');

  rt.toggleFullSize();
  const search = document.createElement('input');
  rt.content.appendChild(search);
  search.focus();
  assert.ok(userIsTyping(), 'a focused text field in a band is typing');
  rt.contentArrived();
  assert.ok(!rt.isFull(), 'no content move lands while the user types');
  search.blur();
  let typing = true;
  setTypingProbe(() => typing);
  assert.ok(userIsTyping(), 'the host probe (terminal typing) counts');
  rt.contentArrived();
  assert.ok(!rt.isFull(), 'typing in the terminal holds it too');
  typing = false;
  setTypingProbe(null);
  rt.setWriting(true); // a review composer in the guest page
  rt.contentArrived();
  assert.ok(!rt.isFull(), "writing in a guest page holds it, which the host's focus cannot see");
  rt.setWriting(false);
  rt.contentArrived();
  assert.ok(rt.isFull(), 'the next content after the user stops lands');

  rt.close();
  rt.contentArrived();
  assert.ok(!rt.isOpen() && !rt.isHidden(), 'content never opens a closed band');
}

// The agent's writes move the band once the agent is through: no thread the
// user sent still waits on it, and the writes have rested. The user's own
// move, or a Send, ends the wait. The split here is picked by hand
// (toggleFullSize), to watch the agent.
{
  const ended = [];
  const SETTLE = 30;
  const rt = createViewerBand({ name: 'wait', escToHide: false, settleMs: SETTLE, onAgentContent: (moved) => ended.push(moved) });
  const rest = (ms = SETTLE + 20) => new Promise((resolve) => setTimeout(resolve, ms));
  rt.open();
  rt.toggleFullSize(); // the split waits for the agent
  rt.agentWrote({ waiting: true }); // the doc edit, its answer still to come
  await rest();
  assert.ok(!rt.isFull(), 'a write while a sent thread waits on the agent leaves the split');
  rt.agentWrote({ waiting: false }); // the answer
  assert.ok(!rt.isFull(), 'the last answer waits for the writes to rest');
  await rest(SETTLE / 2);
  rt.agentWrote({ waiting: false }); // a write right behind it
  await rest(SETTLE / 2 + 5);
  assert.ok(!rt.isFull(), 'each write starts the rest over');
  await rest();
  assert.ok(rt.isFull(), 'then the band comes up full');
  assert.deepStrictEqual(ended, ['grown'], 'and says how it moved');

  rt.withdraw(); // typed in the terminal
  rt.agentWrote({ waiting: false });
  await rest();
  assert.ok(rt.isFull(), 'out of a roll-up too');
  assert.deepStrictEqual(ended.slice(1), ['revealed']);

  rt.toggleFullSize();
  rt.agentWrote({ waiting: true });
  rt.withdraw(); // a key in the terminal, mid-turn
  assert.ok(rt.isHidden());
  rt.agentWrote({ waiting: false });
  await rest();
  assert.ok(rt.isFull(), 'a key in the terminal leaves the wait running');
  assert.deepStrictEqual(ended.slice(2), ['revealed']);

  rt.toggleFullSize();
  rt.agentWrote({ waiting: false });
  rt.userSent(); // a Send before the rest ran out
  await rest();
  assert.ok(rt.isOpen() && !rt.isFull(), 'a Send ends the wait');
  rt.agentWrote({ waiting: false });
  rt.hide(); // by hand, mid-wait
  await rest();
  assert.ok(rt.isHidden(), "the user's move ends it");
  assert.deepStrictEqual(ended.slice(3), [null, null], 'each ending says nothing moved');

  // The status that leaves nothing waiting is the round's last write.
  rt.show();
  rt.toggleFullSize();
  rt.agentWrote({ waiting: true });
  rt.agentWrote({ waiting: false, final: true });
  await rest(5);
  assert.ok(rt.isFull(), 'the last status moves the band without the rest');
  assert.deepStrictEqual(ended.slice(5), ['grown']);

  rt.close();
  rt.agentWrote({ waiting: false });
  await rest();
  assert.strictEqual(ended.length, 6, 'a closed band waits on nothing');
}

// Away: while the user is gone with the terminal moving on, the band stands
// no taller than golden. A full band drops to it, the agent's content leaves
// it as it is, and a reveal or an open lands on it. The return moves nothing,
// and the rules above take over from there.
{
  const ended = [];
  const SETTLE = 30;
  const rest = (ms = SETTLE + 20) => new Promise((resolve) => setTimeout(resolve, ms));
  const away = createViewerBand({ name: 'away', escToHide: false, settleMs: SETTLE, onAgentContent: (moved) => ended.push(moved) });
  const isGolden = () => away.isOpen() && !away.isFull();
  away.open();
  setUserAway(true);
  assert.ok(userIsAway());
  assert.ok(isGolden(), 'going away drops a full band to golden');
  assert.strictEqual(away.contentArrived(), null);
  assert.ok(isGolden(), "the agent's content leaves the split as it is");
  setUserAway(false);
  assert.ok(isGolden(), 'the return moves nothing');
  assert.strictEqual(away.contentArrived(), 'grown');
  assert.ok(away.isFull(), 'and the next content brings the band up full');

  away.withdraw(); // typed in the terminal, then left
  setUserAway(true);
  assert.ok(away.isHidden(), 'going away leaves a rolled-up band rolled up');
  assert.strictEqual(away.contentArrived(), 'revealed');
  assert.ok(isGolden(), "the agent's content reveals it on the split");
  setUserAway(false);
  away.hide(); // by hand
  setUserAway(true);
  assert.strictEqual(away.contentArrived(), null);
  assert.ok(away.isHidden(), 'a roll-up by hand holds while away too');
  away.show(); // the host's own reveal (a review printed again)
  assert.ok(isGolden(), "the host's reveal lands on the split");
  away.close();
  away.open(); // a handoff opened while away
  assert.ok(isGolden(), 'and so does a handoff it opens');
  setUserAway(false);
  away.hide();
  away.show();
  assert.ok(away.isFull(), 'back, a reveal lands full again');

  // The wait on the agent runs on through the drop, and ends on the split.
  away.agentWrote({ waiting: true });
  setUserAway(true);
  assert.ok(isGolden());
  away.agentWrote({ waiting: false });
  await rest();
  assert.ok(isGolden(), "the agent's last write leaves the split too");
  assert.deepStrictEqual(ended, [null], 'and says nothing moved');
  setUserAway(false);

  // Nothing moves the text being typed, away or not.
  away.toggleFullSize(); // full, by hand
  const field = document.createElement('textarea');
  away.content.appendChild(field);
  field.focus();
  setUserAway(true);
  assert.ok(away.isFull(), 'a band left mid-sentence stays as it is');
  field.remove();
  setUserAway(false);
  away.close();
}

// The viewer is told when a band comes up for the agent's content and not by
// the user's hand: the keyboard is where the user left it then. And a
// viewer that gives the terminal its place back as the band rolls up (a
// view over the window, left with the band) has the handle snapped to the
// grid that is there after, not to none.
{
  const shows = [];
  let grid = null; // the terminal is out of its place: nothing to snap to
  const hooked = createViewerBand({
    name: 'hooks',
    escToHide: false,
    getTerminalGrid: () => grid,
    onShow: (how) => shows.push(how && how.byAgent),
    onHide: () => { grid = { top: 0, cellHeight: 19 }; }, // the view goes, the terminal is home
  });
  hooked.open();
  hooked.withdraw();
  assert.equal(hooked.shell.style.getPropertyValue('--vb-collapsed-h'), '19px',
    'the handle is snapped once the viewer has put the terminal back');
  hooked.contentArrived();
  assert.deepEqual(shows, [true], "a band brought up by the agent's content says so");
  hooked.hide();
  hooked.show();
  hooked.hide();
  hooked.toggle();
  assert.deepEqual(shows, [true, false, false], 'one shown by hand does not');
  grid = null;
  hooked.close();
}

console.log('viewer-band test passed');
})().catch((err) => { console.error(err); process.exit(1); });


