// A number for each row of the terminal, for the phone view to place rows by.
//
// A row's number is its place in the buffer plus how many rows have left the
// scrollback's top. So a row keeps it for good, and once it is above the screen,
// where no program can write, the number says what the text is.
//
// That holds until rows are laid out anew: a new width, a cleared scrollback, rows
// taken out of it (regrid.js). Then a new numbering begins, a generation, and no
// number of an older one means anything. One begins as well where the hub lacks
// something it was sent. Its name is the time it began, so that a page loaded
// again takes none that was used.

function createRowNumbers(terminal) {
  let gen = 0;
  let gone = 0; // rows that have left the top in this generation
  let anew = true;
  let mark = null; // on the last row above the screen: it tells how far rows went up
  let at = 0; // where that was
  let unmarked = false; // began while a full-screen program was on
  let { cols } = terminal;

  const renumber = () => { anew = true; };
  const resized = terminal.onResize((size) => {
    if (size.cols !== cols) renumber();
    cols = size.cols;
  });
  const dropMark = () => {
    if (mark) mark.dispose();
    mark = null;
  };

  // As of now. begun: this is the generation's first reading.
  function read() {
    const { active, normal } = terminal.buffer;
    const isNormal = active.type === 'normal';
    const begun = anew || (mark !== null && mark.isDisposed) || (unmarked && isNormal);
    if (begun) {
      gen = Math.max(gen + 1, Date.now());
      gone = 0;
      dropMark();
      anew = false;
      // A marker goes on the buffer in use only. Without one it is not known
      // what the first output after the program did, so that begins another.
      unmarked = !isNormal;
    } else if (mark) {
      gone += at - mark.line;
      at = mark.line;
    }
    if (isNormal) {
      const last = normal.baseY - 1;
      if (last < 0) dropMark();
      else if (!mark || mark.line !== last) {
        dropMark();
        mark = terminal.registerMarker(-1 - normal.cursorY) || null;
        at = last;
      }
    }
    return { gen, gone, begun };
  }

  return {
    read,
    renumber,
    dispose() { resized.dispose(); dropMark(); },
  };
}

module.exports = { createRowNumbers };
