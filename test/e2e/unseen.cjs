// Loaded before the app in a test on macOS and Windows (electron.mjs), so that whoever is
// at the machine does not notice the test: its windows are drawn but fully transparent,
// clicks go through them, and the keyboard stays the user's, and on macOS the Dock and
// the clipboard too.
const { app, dialog, screen, systemPreferences } = require('electron');

const mac = process.platform === 'darwin';
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows'); // drawn under the user's windows too
if (!mac) app.commandLine.appendSwitch('force-device-scale-factor', '1'); // as large at any scaling of the display

// A launch that fails says so in a box, which would be on their screen and hold the test
// until it is closed.
dialog.showErrorBox = (title, content) => console.error(`${title}: ${content}`);

// What the app asks of the focus and of the Dock is kept here and answered from here, as
// if nothing else were on the screen.
app.on('browser-window-created', (_event, win) => {
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setFullScreenable(false); // on macOS it would slide the user's windows away and take the front
  if (mac) win.setHiddenInMissionControl(true);
  else {
    win.setFocusable(false); // Windows can give it the keyboard later, as the user leaves another window
    // maximize() shows a window, in front and with the keyboard.
    win.maximize = () => win.setBounds(screen.getDisplayMatching(win.getBounds()).workArea);
  }
  let focused = false;
  const turn = (to) => {
    if (focused === to || win.isDestroyed()) return;
    focused = to;
    win.emit(to ? 'focus' : 'blur');
  };
  const [hide, showInactive] = [win.hide.bind(win), win.showInactive.bind(win)];
  win.isFocused = () => focused;
  win.showInactive = () => {
    showInactive();
    if (!mac) win.setSkipTaskbar(true); // Windows gives a window its button as it is shown
  };
  win.show = () => { win.showInactive(); turn(true); };
  win.focus = () => { if (win.isVisible()) turn(true); };
  win.blur = () => turn(false);
  win.hide = () => { hide(); turn(false); };
});

if (mac) {
  app.setActivationPolicy('accessory'); // no place in the Dock, and it does not come forward as it starts
  let docked = true;
  app.dock.show = async () => { docked = true; };
  app.dock.hide = () => { docked = false; };
  app.dock.isVisible = () => docked;
  // Nor does the app see their pointer, or ask their Dock what it is on.
  app.once('ready', () => {
    const { x, y, width, height } = screen.getPrimaryDisplay().bounds;
    screen.getCursorScreenPoint = () => ({ x: x + width / 2, y: y + height / 2 });
    systemPreferences.isTrustedAccessibilityClient = () => false;
  });

  const koffi = require('koffi');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const classNamed = objc.func('void *objc_getClass(const char *)');
  const classOf = objc.func('void *object_getClass(void *)');
  const sizeOf = objc.func('size_t class_getInstanceSize(void *)');
  const selector = objc.func('void *sel_registerName(const char *)');
  const send = objc.func('void *objc_msgSend(void *, void *)');
  const compare = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *']);
  const copy = koffi.load('/usr/lib/libSystem.B.dylib').func('void *memcpy(void *, void *, size_t)');
  const tell = (object, name) => send(object, selector(name));

  // Electron brings the app forward with a window or a page that gets the focus. The calls
  // it does so with are given the body of others that change nothing here.
  const method = objc.func('void *class_getInstanceMethod(void *, void *)');
  const bodyOf = objc.func('void *method_getImplementation(void *)');
  const setBody = objc.func('void *method_setImplementation(void *, void *)');
  const ofApp = (name) => method(classNamed('NSApplication'), selector(name));
  setBody(ofApp('activateIgnoringOtherApps:'), bodyOf(ofApp('setWindowsNeedUpdate:')));
  setBody(ofApp('activate'), bodyOf(ofApp('updateWindows')));
  // Now and then macOS itself does, as the app starts: the one before is put back at once.
  const inFront = () => tell(tell(classNamed('NSWorkspace'), 'sharedWorkspace'), 'frontmostApplication');
  const before = tell(inFront(), 'retain');
  const activate = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'size_t']);
  app.on('did-become-active', () => activate(before, selector('activateWithOptions:'), 0));

  // A window has the size a test asks for. macOS keeps one within what the Dock leaves of
  // the screen, and how much that is is up to the user.
  koffi.struct('NSRect', { x: 'double', y: 'double', width: 'double', height: 'double' });
  const constrain = koffi.pointer(koffi.proto('NSRect constrainFrameRect(void *, void *, NSRect, void *)'));
  const setOwnBody = objc.func('method_setImplementation', 'void *', ['void *', constrain]);
  setOwnBody(method(classNamed('NSWindow'), selector('constrainFrameRect:toScreen:')), koffi.register((_window, _name, frame) => frame, constrain));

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
}
