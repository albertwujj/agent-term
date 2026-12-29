// macOS: whether a tile of AgentTerm's is at a point of the Dock (dock-hover.js).
//
// The Dock tells what is where to a process that may use accessibility, and a process
// started from a terminal app has that from the terminal. AgentTerm does not ask for the
// permission, which lets an app control the computer: without it, this cannot tell.
//
// The tiles of all the sessions have one name, and the Dock does not say whose each is.

const DOCK_BUNDLE_ID = 'com.apple.dock';
const ANSWER_WITHIN_S = 0.1; // the Dock is asked on the main thread
const UTF8 = 0x08000100;
const NOTHING_THERE = -25212; // kAXErrorNoValue

function openDock() {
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
  const string = (text) => newString(null, text, UTF8);
  const dockBundle = string(DOCK_BUNDLE_ID);
  return {
    string,
    same: cf.func('bool CFEqual(void *, void *)'),
    release: cf.func('void CFRelease(void *)'),
    at: ax.func('int AXUIElementCopyElementAtPosition(void *, float, float, _Out_ void **)'),
    read: ax.func('int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)'),
    find() {
      const apps = sendWith(classNamed('NSRunningApplication'), selector('runningApplicationsWithBundleIdentifier:'), dockBundle);
      const dock = apps && send(apps, selector('firstObject'));
      if (!dock) return null;
      const element = ax.func('void *AXUIElementCreateApplication(int)')(pidOf(dock, selector('processIdentifier')));
      ax.func('int AXUIElementSetMessagingTimeout(void *, float)')(element, ANSWER_WITHIN_S);
      return element;
    },
  };
}

// isTrusted: whether this process may use accessibility now. name: the tiles'.
// The answer for a point is true, false, or null where it cannot tell.
function createDockTiles({ isTrusted, name, log = () => {} }) {
  let api = null;
  let failed = false;
  let dock = null;
  let title = null;
  let ours = null;
  return function isOurs({ x, y }) {
    if (failed || !isTrusted()) return null;
    try {
      if (!api) {
        api = openDock();
        [title, ours] = [api.string('AXTitle'), api.string(name)];
      }
      dock = dock || api.find();
      if (!dock) return false;
      const tile = [null];
      const error = api.at(dock, x, y, tile);
      if (error) {
        if (error !== NOTHING_THERE) { api.release(dock); dock = null; } // it may have started anew
        return false;
      }
      const its = [null];
      const has = api.read(tile[0], title, its) === 0 && its[0];
      const answer = !!has && api.same(its[0], ours);
      if (has) api.release(its[0]);
      api.release(tile[0]);
      return answer;
    } catch (err) {
      failed = true;
      log('[dock] cannot ask the Dock for its tiles: ' + (err && err.message));
      return null;
    }
  };
}

module.exports = { createDockTiles };
