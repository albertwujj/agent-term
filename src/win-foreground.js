// Windows lets only the app that had the latest input come to the front, or one
// which that app lets; any other only flashes its taskbar button. A press in
// Chrome's panel is Chrome's input, and a press in AgentTerm is AgentTerm's.
// https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow

const ANY_PROCESS = 0xFFFFFFFF; // ASFW_ANY

function createForeground({ platform = process.platform, pointerSize = process.arch === 'ia32' ? 4 : 8,
  loadKoffi = () => require('koffi'), log = () => {} } = {}) {
  let calls = null;
  function user32() {
    if (!calls) {
      const library = loadKoffi().load('user32.dll');
      calls = {
        sendInput: library.func('uint32 __stdcall SendInput(uint32 count, void *inputs, int size)'),
        allow: library.func('int __stdcall AllowSetForegroundWindow(uint32 process)'),
      };
    }
    return calls;
  }
  const attempt = (what, run) => {
    if (platform !== 'win32') return;
    try { if (!run(user32())) log(`[foreground] ${what} was refused`); }
    catch (err) { log(`[foreground] ${what} failed: ${err && err.message}`); }
  };
  return {
    // Have the latest input: a mouse event that moves and presses nothing. An
    // INPUT of zeros is one.
    claim() {
      const input = Buffer.alloc(pointerSize === 8 ? 40 : 28);
      attempt('taking the front', ({ sendInput }) => sendInput(1, input, input.length));
    },
    // Let another app come to the front, which it can until the next input.
    allowOthers() { attempt('letting another app to the front', ({ allow }) => allow(ANY_PROCESS)); },
  };
}

module.exports = { createForeground };
