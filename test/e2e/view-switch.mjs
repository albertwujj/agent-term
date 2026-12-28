// Going between a page's views as a reader does, for the tests.
//
// A document opens in the three columns (src/markdown-viewer.js,
// state.layout), and a review does (src/web-viewer.js, reviewLayout). The
// band's own page, the two columns, is what a reader asks for by hand.

const VIEW = '.md-column-focus, .web-column-view';

// The band's page at full, from the three columns it opened in: a test of
// the page asks for it once the view is up, as the size chord does, which
// is the split from the columns and the page at full from the split (main
// catches the chord before the page, so its action is sent as main sends
// it).
export async function showPages(app, page, { timeout = 20_000 } = {}) {
  const size = () => app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size');
  });
  await page.waitForSelector(VIEW, { state: 'attached', timeout });
  await size();
  await page.waitForFunction((view) => !document.querySelector(view)
    && !!document.querySelector('.vb-shell.open:not(.vb-full)'), VIEW, { timeout });
  await size();
  await page.waitForFunction((view) => !document.querySelector(view)
    && !!document.querySelector('.vb-shell.open.vb-full'), VIEW, { timeout });
}

// A press on a full view's bar off its buttons (src/full-view.js,
// bindViewBar), on the blank after the page's name: the terminal alone, or
// with the modifier (Cmd, Ctrl off macOS) the split, the band's page over
// the terminal. The pointer leaves the bar after.
export async function pressViewBar(page, { modifier = false } = {}) {
  const at = await page.evaluate(() => {
    const bar = [...document.querySelectorAll('.md-full-view-bar')].find((el) => el.getClientRects().length);
    if (!bar) return null;
    const space = bar.querySelector('.md-full-view-space').getBoundingClientRect();
    const box = bar.getBoundingClientRect();
    return { x: space.left + space.width / 2, y: box.top + box.height / 2 };
  });
  if (!at) throw new Error('no view bar to press');
  if (modifier) await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(at.x, at.y, { delay: 90 }); // as long as a hand's: focus moves meanwhile
  if (modifier) await page.keyboard.up('ControlOrMeta');
  await page.mouse.move(at.x, Math.max(0, at.y - 300));
}
