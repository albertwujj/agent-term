// Loaded before the app in a test on macOS (electron.mjs): its windows open without
// taking the keyboard, which is with whoever is at the screen. What they type would
// otherwise land in the test, and be lost to them.
const { app } = require('electron');

app.setActivationPolicy('accessory'); // an app with no place in the Dock does not come forward as it starts
app.focus = () => {};
app.on('browser-window-created', (_event, win) => {
  win.show = () => win.showInactive();
  win.focus = () => {};
});
