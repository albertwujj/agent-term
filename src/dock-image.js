// macOS: a new image on this process's Dock tile, under the blue bar that is on it.
//
// app.dock.setIcon draws the tile anew without the bar, which then has to be put back:
// with the images of a fade the bar flashes. While the bar shows, the tile has a view of
// Electron's, an image with the bar in it, and here that view gets the other image.

function openTile() {
  const koffi = require('koffi');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const classNamed = objc.func('void *objc_getClass(const char *)');
  const selector = objc.func('void *sel_registerName(const char *)');
  const send = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
  const sendWith = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
  const sendBytes = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'const uint8_t *', 'size_t']);
  const tell = (object, name) => send(object, selector(name));

  return function put(png) {
    const tile = tell(tell(classNamed('NSApplication'), 'sharedApplication'), 'dockTile');
    const view = tell(tile, 'contentView');
    const data = sendBytes(classNamed('NSData'), selector('dataWithBytes:length:'), png, png.length);
    const image = view && sendWith(tell(classNamed('NSImage'), 'alloc'), selector('initWithData:'), data);
    if (!image) return false;
    sendWith(view, selector('setImage:'), image);
    tell(image, 'release'); // the view keeps it
    tell(tile, 'display');
    return true;
  };
}

// The function it returns puts a nativeImage on the tile, and says whether it did.
function createImageUnderBar({ open = openTile, log = () => {} } = {}) {
  let put = null;
  return function putUnderBar(image) {
    try {
      put = put || open();
      return put(image.toPNG());
    } catch (error) {
      log(`[dock] the image under the bar: ${error.message}`);
      put = () => false;
      return false;
    }
  };
}

module.exports = { createImageUnderBar };
