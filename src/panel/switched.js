// The user switches to a window whose terminal is in Chrome: with one tab there, that is
// what they came for, and Chrome comes forward on it. With several the window lists them
// (cover.js).
//
// Nothing tells a switch from focus that lands here as another window closes. The wait is
// for that: closing windows one after another, the user is on to the next before it is
// over. It is also as short as the words for it can be and still be read as words.
//
// A window that AgentTerm itself brings forward has something to be done in it, a choice
// between files say, and stays. So does one in which a key is pressed meanwhile.

const WAIT_MS = 500;
const COMES_MS = 1500; // the words stay until Chrome covers them, or this long

// tabs(): those the session has in Chrome now, none where its terminal is not there.
// go(id): resolves to whether Chrome came forward on that tab. say(on): the window says
// that it is going, or no longer.
function createSwitched({ tabs, go, say, waitMs = WAIT_MS }) {
  let timer = null;
  let saying = false;
  let brought = false; // it is in front, or on its way there, by AgentTerm's own doing
  const only = () => { const all = tabs(); return all.length === 1 ? all[0] : null; };

  function tell(on) {
    if (saying === on) return;
    saying = on;
    say(on);
  }
  function stop() {
    clearTimeout(timer);
    timer = null;
    tell(false);
  }
  async function arrive() {
    timer = null;
    const tab = only();
    const came = !!tab && await go(tab.id);
    if (!saying || timer) return; // the window was left meanwhile
    if (came) timer = setTimeout(stop, COMES_MS); else stop();
  }
  return {
    focused() {
      if (brought || !only()) return;
      stop();
      tell(true);
      timer = setTimeout(arrive, waitMs);
    },
    left() {
      brought = false;
      stop();
    },
    // A key in the window, or its close button: the user has something to do here.
    used: stop,
    // Before the window is brought forward, and after a dialog of its own, which had the focus.
    bring() {
      brought = true;
      stop();
    },
  };
}

module.exports = { createSwitched, WAIT_MS };
