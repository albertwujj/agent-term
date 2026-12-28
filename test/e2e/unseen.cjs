// Loaded before the app in a test on macOS (electron.mjs), so that whoever is at the
// Mac does not notice the test: its windows are drawn but fully transparent, clicks go
// through them, and the keyboard, the Dock and the clipboard stay the user's.
const { app } = require('electron');
const koffi = require('koffi');

app.setActivationPolicy('accessory'); // no place in the Dock, and it does not come forward as it starts

// What the app asks of the Dock and of the focus is kept here and answered from here,
// as if nothing else were on the Mac.
let docked = true;
app.dock.show = async () => { docked = true; };
app.dock.hide = () => { docked = false; };
app.dock.isVisible = () => docked;

app.on('browser-window-created', (_event, win) => {
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setHiddenInMissionControl(true);
  win.setFullScreenable(false); // full screen, it would slide the user's windows away and take the front
  let focused = false;
  const turn = (to) => {
    if (focused === to || win.isDestroyed()) return;
    focused = to;
    win.emit(to ? 'focus' : 'blur');
  };
  const hide = win.hide.bind(win);
  win.isFocused = () => focused;
  win.show = () => { win.showInactive(); turn(true); };
  win.focus = () => { if (win.isVisible()) turn(true); };
  win.blur = () => turn(false);
  win.hide = () => { hide(); turn(false); };
});

const objc = koffi.load('/usr/lib/libobjc.A.dylib');
const classNamed = objc.func('void *objc_getClass(const char *)');
const classOf = objc.func('void *object_getClass(void *)');
const sizeOf = objc.func('size_t class_getInstanceSize(void *)');
const selector = objc.func('void *sel_registerName(const char *)');
const send = objc.func('void *objc_msgSend(void *, void *)');
const compare = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *']);
const copy = koffi.load('/usr/lib/libSystem.B.dylib').func('void *memcpy(void *, void *, size_t)');
const tell = (object, name) => send(object, selector(name));

// Electron brings the app forward by itself for a window that is created shown. The
// calls it does so with are given the body of others that change nothing here. The
// activation policy that forbids it stops the drawing of some windows.
const method = objc.func('void *class_getInstanceMethod(void *, void *)');
const bodyOf = objc.func('void *method_getImplementation(void *)');
const setBody = objc.func('void *method_setImplementation(void *, void *)');
const ofApp = (name) => method(classNamed('NSApplication'), selector(name));
setBody(ofApp('activateIgnoringOtherApps:'), bodyOf(ofApp('setWindowsNeedUpdate:')));
setBody(ofApp('activate'), bodyOf(ofApp('updateWindows')));
// Now and then macOS itself brings an app forward as it starts: the one before is put
// back at once.
const inFront = () => tell(tell(classNamed('NSWorkspace'), 'sharedWorkspace'), 'frontmostApplication');
const before = tell(inFront(), 'retain');
const activate = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'size_t']);
app.on('did-become-active', () => activate(before, selector('activateWithOptions:'), 0));

// A clipboard of its own. AppKit has one object for the user's, which Chromium asks for
// by name each time: here it is made to stand for another, in this process only.
const pasteboards = classNamed('NSPasteboard');
const users = tell(pasteboards, 'generalPasteboard');
const own = tell(tell(pasteboards, 'pasteboardWithUniqueName'), 'retain');
copy(users, own, sizeOf(classOf(own)));
if (!compare(tell(tell(pasteboards, 'generalPasteboard'), 'name'), selector('isEqualToString:'), tell(own, 'name'))) {
  throw new Error('[agent-term e2e] the test would use the clipboard of whoever is at this Mac');
}
process.on('exit', () => tell(own, 'releaseGlobally'));
