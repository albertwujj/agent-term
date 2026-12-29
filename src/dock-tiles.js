// macOS: whether this process's own tile is at a point of the Dock (dock-hover.js).
//
// The Dock tells what is where to a process that may use accessibility, and a process
// started from a terminal app has that from the terminal. AgentTerm does not ask for the
// permission, which lets an app control the computer: without it, this cannot tell.
//
// The tiles of all the sessions have one name, and the Dock does not say whose each is.
// But it puts a new one last, so a process knows its own as it comes, and the Dock's
// handle to a tile follows it from then on, wherever it goes. A click on a tile goes to
// its process, with the pointer on it: that settles it, should the first have been wrong,
// as it can be for two that start within some hundredths of a second (at 0.1 s it is not).
// A badge would tell the tiles apart too, but even one with nothing in it is a red dot.

const DOCK_BUNDLE_ID = 'com.apple.dock';
const ANSWER_WITHIN_S = 0.1; // the Dock is asked on the main thread
const UTF8 = 0x08000100;
const NOTHING_THERE = -25212; // kAXErrorNoValue

// What is asked of the Dock. A tile that is handed out is let go of with release.
function openDock(name) {
  const koffi = require('koffi');
  const ax = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const classNamed = objc.func('void *objc_getClass(const char *)');
  const selector = objc.func('void *sel_registerName(const char *)');
  const send = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
  const sendWith = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
  const pidOf = objc.func('objc_msgSend', 'int', ['void *', 'void *']);
  const newString = cf.func('void *CFStringCreateWithCString(void *, const char *, uint32_t)');
  const same = cf.func('bool CFEqual(void *, void *)');
  const retain = cf.func('void *CFRetain(void *)');
  const release = cf.func('void CFRelease(void *)');
  const count = cf.func('long CFArrayGetCount(void *)');
  const item = cf.func('void *CFArrayGetValueAtIndex(void *, long)');
  const elementOf = ax.func('void *AXUIElementCreateApplication(int)');
  const answerWithin = ax.func('int AXUIElementSetMessagingTimeout(void *, float)');
  const elementAt = ax.func('int AXUIElementCopyElementAtPosition(void *, float, float, _Out_ void **)');
  const copyValue = ax.func('int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)');
  const [dockBundle, title, children, ours] = [DOCK_BUNDLE_ID, 'AXTitle', 'AXChildren', name].map((text) => newString(null, text, UTF8));
  let dock = null;

  function find() {
    if (dock) return dock;
    const apps = sendWith(classNamed('NSRunningApplication'), selector('runningApplicationsWithBundleIdentifier:'), dockBundle);
    const running = apps && send(apps, selector('firstObject'));
    if (!running) return null;
    dock = elementOf(pidOf(running, selector('processIdentifier')));
    answerWithin(dock, ANSWER_WITHIN_S);
    return dock;
  }
  function lose() { // it may have started anew
    if (dock) release(dock);
    dock = null;
  }
  function copy(element, attribute) {
    const out = [null];
    return copyValue(element, attribute, out) === 0 ? out[0] : null;
  }
  function childrenOf(element) {
    const array = copy(element, children);
    if (!array) return [];
    const all = Array.from({ length: Number(count(array)) }, (_, i) => retain(item(array, i)));
    release(array);
    return all;
  }
  function isOurs(tile) {
    const its = copy(tile, title);
    if (!its) return false;
    const answer = same(its, ours);
    release(its);
    return answer;
  }
  return {
    same,
    release,
    isOurs,
    // The tile at a point: null for none, undefined where the Dock did not answer.
    at({ x, y }) {
      if (!find()) return undefined;
      const tile = [null];
      const error = elementAt(dock, x, y, tile);
      if (!error) return tile[0];
      if (error === NOTHING_THERE) return null;
      lose();
      return undefined;
    },
    // Those with our name, in the Dock's order.
    ours() {
      if (!find()) return [];
      const lists = childrenOf(dock);
      if (!lists.length) lose();
      const all = lists.flatMap(childrenOf);
      lists.forEach(release);
      return all.filter((tile) => isOurs(tile) || release(tile));
    },
  };
}

// isTrusted: whether this process may use accessibility now. name: the tiles'.
function createDockTiles({ isTrusted, name, open = openDock, log = () => {} }) {
  let dock = null;
  let failed = false;
  let mine = null;
  let before = null; // the tiles there were as this one was about to come

  function keep(tile) {
    if (mine) dock.release(mine);
    mine = tile;
  }
  function ask(what, otherwise) {
    if (failed || !isTrusted()) return otherwise;
    try {
      dock = dock || open(name);
      return what();
    } catch (err) {
      failed = true;
      log('[dock] cannot ask the Dock for its tiles: ' + (err && err.message));
      return otherwise;
    }
  }
  // Of the tiles that were not there before, the last: true once it is there.
  function claimLast() {
    const tiles = dock.ours();
    const fresh = tiles.filter((tile) => !(before || []).some((one) => dock.same(one, tile)));
    const own = fresh.at(-1);
    tiles.forEach((tile) => tile !== own && dock.release(tile));
    if (!own) return false;
    (before || []).forEach(dock.release);
    before = null;
    keep(own);
    return true;
  }

  return {
    // This process's tile is about to come, among those there are.
    expect: () => ask(() => { keep(null); (before || []).forEach(dock.release); before = dock.ours(); return true; }, false),
    // It has come.
    claimLast: () => ask(claimLast, false),
    // It is the one at this point.
    claimAt: (point) => ask(() => {
      const tile = dock.at(point);
      if (!tile) return false;
      if (dock.isOurs(tile)) { keep(tile); return true; }
      dock.release(tile);
      return false;
    }, false),
    // Whether it is at this point: null where that cannot be told. While a process does
    // not know its own, any with our name will do.
    isMine: (point) => ask(() => {
      const tile = dock.at(point);
      if (tile === undefined) keep(null); // the tiles of a Dock that started anew are others
      if (!tile) return false;
      const answer = mine ? dock.same(mine, tile) : dock.isOurs(tile);
      const lost = !answer && !!mine && !dock.isOurs(mine);
      if (lost) keep(null);
      const any = lost && dock.isOurs(tile);
      dock.release(tile);
      return answer || any;
    }, null),
  };
}

module.exports = { createDockTiles };
