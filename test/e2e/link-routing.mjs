// End-to-end regression: where a clicked link ends up.
//
// A link that asks for a new window (target=_blank, window.open) used to get a
// bare BrowserWindow — the app's icon, no address bar, no back button. Every such
// link now goes to the system browser, as does an http link inside a rendered
// review or an md doc, while a plain link on a browsed page keeps navigating in
// place. shell.openExternal is stubbed in-process, so a run opens no browser.

import { launchElectron } from './electron.mjs';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = path.join(APP_DIR, 'test', 'fixtures');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
function check(name, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
  if (!ok) failures++;
}

function makeReviewRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'at-link-routing-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'user.name', 'e2e');
  fs.writeFileSync(path.join(repo, 'f.py'), 'a = 1\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  fs.appendFileSync(path.join(repo, 'f.py'), 'a = 2\n');
  git('commit', '-qam', 'two');
  const range = `${git('rev-parse', 'HEAD~1')}..${git('rev-parse', 'HEAD')}`;
  const dir = path.join(repo, '.git', 'review', 'main');
  fs.mkdirSync(dir, { recursive: true });
  const pkg = path.join(dir, 'main.md');
  fs.writeFileSync(pkg, `---\nrange: ${range}\n---\n\n# Review\n\nA change to f.py.\n\n:::diff f.py L1-2\n`);
  return { repo, pkg };
}

async function run() {
  let reviewRepo = null;
  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', APP_DIR],
    timeout: 45_000,
  });
  const page = await app.firstWindow();
  try {
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
    await sleep(1200);
    await page.keyboard.press('Escape'); // the startup session picker
    await sleep(300);

    // Record what would have been handed to the browser instead of opening one.
    await app.evaluate(({ shell }) => {
      globalThis.__ext = [];
      shell.openExternal = (u) => { globalThis.__ext.push(u); return Promise.resolve(); };
    });
    const drainExternal = () => app.evaluate(() => {
      const seen = globalThis.__ext;
      globalThis.__ext = [];
      return seen;
    });
    const state = () => app.evaluate(({ BrowserWindow, webContents }) => {
      const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview');
      return {
        windows: BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()),
        guest: guest ? guest.getURL() : null,
      };
    });
    // A review page follows a link only on a modified click — the plain one belongs
    // to its commenting gestures — so the guest click carries metaKey when asked.
    const clickInGuest = (id, { follow = false } = {}) => app.evaluate(({ webContents }, [elId, withModifier]) => {
      const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview');
      return guest.executeJavaScript(
        `document.getElementById(${JSON.stringify(elId)}).dispatchEvent(`
        + `new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: ${!!withModifier} }))`,
      );
    }, [id, follow]);
    const runCommand = async (command) => {
      await page.locator('.xterm-helper-textarea').focus();
      await page.keyboard.type(command);
      await page.keyboard.press('Enter');
      await sleep(400);
    };
    const openViewer = async (target, selector) => {
      await runCommand(`echo ${target}`);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url');
      });
      await page.waitForSelector(selector, { timeout: 10_000 });
      await sleep(1200);
    };
    const isShell = (u) => /src[/\\]index\.html$/.test(u || '');

    // --- web viewer: popups leave, plain links keep browsing in place ---
    await openViewer(url.pathToFileURL(path.join(FIXTURES, 'e2e-link-popup.html')).href, '.vb-shell.vb-web.open');

    await clickInGuest('blank');
    await sleep(900);
    let s = await state();
    check('target=_blank spawns no app window', s.windows.length === 1 && isShell(s.windows[0]), s.windows);
    check('target=_blank goes to the system browser',
      (await drainExternal()).includes('https://example.com/blank-target'));

    await clickInGuest('popup');
    await sleep(900);
    s = await state();
    check('window.open spawns no app window', s.windows.length === 1 && isShell(s.windows[0]), s.windows);
    check('window.open goes to the system browser',
      (await drainExternal()).includes('https://example.com/js-popup'));

    await clickInGuest('inline');
    await sleep(1200);
    s = await state();
    check('plain link still browses in place', /e2e-link-popup\.html\?browsed=1/.test(s.guest || ''), s.guest);
    check('plain link stayed in the viewer', (await drainExternal()).length === 0);

    // --- review page: switching from an existing generic guest recreates it
    // with the review preload; http links leave and the review stays put. ---
    reviewRepo = makeReviewRepo();
    await runCommand(`echo review://${reviewRepo.pkg}`);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url');
    });
    await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 10_000 });
    await sleep(1200);
    // Add deterministic links to a genuine generated review. The review
    // preload's handlers are delegated, so these exercise the real routing
    // without coupling this test to the renderer's document prose.
    await app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview');
      return guest.executeJavaScript(`(() => {
        const fixture = document.createElement('div');
        fixture.innerHTML = '<h2 id="top">review link fixture</h2>'
          + '<p><a id="ext" href="https://example.com/review-ext">external</a></p>'
          + '<p><a id="frag" href="#top">fragment</a></p>';
        document.body.prepend(fixture);
      })()`);
    });

    await clickInGuest('ext');
    await sleep(900);
    s = await state();
    check('a plain click on a review link follows nothing', (await drainExternal()).length === 0);
    check('and the review page stays put', /\/\.git\/review\/main\/main\.html$/.test(s.guest || ''), s.guest);

    await clickInGuest('ext', { follow: true });
    await sleep(900);
    s = await state();
    check('a modified click on a review link goes to the system browser',
      (await drainExternal()).includes('https://example.com/review-ext'));
    check('review page was not navigated away', /\/\.git\/review\/main\/main\.html$/.test(s.guest || ''), s.guest);

    await clickInGuest('frag');
    await sleep(600);
    s = await state();
    check('review in-page fragment nav still works', /\/\.git\/review\/main\/main\.html#top$/.test(s.guest || ''), s.guest);
    check('fragment nav stayed in the viewer', (await drainExternal()).length === 0);

    // --- md viewer: http leaves, a relative link never eats the app shell ---
    await page.locator('.vb-shell.vb-web .vb-close').dispatchEvent('click');
    await sleep(600);
    await openViewer(path.join(FIXTURES, 'e2e-md-links.md'), '.vb-shell.vb-md.open');
    await page.waitForSelector('.md-viewer-body a', { timeout: 10_000 });

    const clickDocLink = (selector, follow) => page.evaluate(([sel, withModifier]) => {
      document.querySelector(sel).dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: withModifier }),
      );
    }, [selector, follow]);

    await clickDocLink('a[href^="https://example.com/md-ext"]', false);
    await sleep(700);
    check('a plain click on an md link follows nothing', (await drainExternal()).length === 0);
    check('it arms the block for a comment instead',
      await page.evaluate(() => !!document.querySelector('.md-comment-target-active')));
    check('and the hint names the modifier',
      await page.evaluate(() => /click follows/.test(document.querySelector('.md-bar-hint.on')?.textContent || '')));
    await page.keyboard.press('Escape');
    await sleep(300);

    await clickDocLink('a[href^="https://example.com/md-ext"]', true);
    await sleep(700);
    check('md viewer http link goes to the system browser on a modified click',
      (await drainExternal()).includes('https://example.com/md-ext'));

    // A real press moves a pixel or two, which would start the browser's own
    // image drag; that fires no click, so the follow was lost. Synthetic click
    // events can't show this, so this one is a real, slightly moving press.
    const image = await page.evaluate(() => {
      for (const img of document.querySelectorAll('.md-viewer-body a[href] > img')) {
        const r = img.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        if (r.width > 0 && document.elementFromPoint(x, y) === img) return { x, y };
      }
      return null;
    });
    check('the linked image is on screen', !!image);
    if (image) {
      await page.mouse.move(image.x, image.y);
      await page.keyboard.down('Meta');
      await page.mouse.down();
      await page.mouse.move(image.x + 3, image.y + 1, { steps: 3 });
      await page.mouse.up();
      await page.keyboard.up('Meta');
      await sleep(700);
      check('a modified press that moves a little still follows a linked image',
        (await drainExternal()).includes('https://example.com/md-image'));
    }

    // A link to a doc that is not there leaves the doc being read as it was,
    // and says which path it tried.
    await clickDocLink('a[href="./e2e-md-missing.md"]', true);
    await sleep(700);
    const missed = await page.evaluate(() => ({
      heading: document.querySelector('.md-viewer-body h1')?.textContent || '',
      title: document.querySelector('.vb-shell.vb-md .vb-title')?.textContent || '',
      error: !!document.querySelector('.md-viewer-error'),
      // Said in the view the document is in: the three columns have their
      // own place for it, over the window's.
      toast: Array.from(document.querySelectorAll('body > div, .md-full-view-toast'))
        .map((el) => el.textContent).find((text) => /^File not found: /.test(text)) || '',
    }));
    check('a link to a missing doc keeps the doc being read',
      /md link fixture/i.test(missed.heading) && /e2e-md-links\.md$/.test(missed.title) && !missed.error, missed);
    check('and says which path it tried', missed.toast.endsWith('/test/fixtures/e2e-md-missing.md'), missed.toast);

    await clickDocLink('a[href="./e2e-md-link-target.md"]', true);
    await page.waitForFunction(
      () => /md link target/i.test(document.querySelector('.md-viewer-body h1')?.textContent || ''),
      { timeout: 10_000 },
    ).catch(() => {});
    s = await state();
    const shown = await page.evaluate(() => ({
      heading: document.querySelector('.md-viewer-body h1')?.textContent || '',
      title: document.querySelector('.vb-shell.vb-md .vb-title')?.textContent || '',
    }));
    check('md viewer relative link opens that doc in the viewer',
      /md link target/i.test(shown.heading) && /e2e-md-link-target\.md/.test(shown.title), shown);
    check('following a doc link never navigates the app shell',
      s.windows.length === 1 && isShell(s.windows[0]), s.windows);
    check('following a doc link stays out of the browser', (await drainExternal()).length === 0);

    // --- a #fragment goes to the heading GitHub gives that id ---
    // The far heading, its copy on show: whether it wears the landing mark,
    // and where its top is in the scroller that shows it.
    const farHeading = () => page.evaluate(() => {
      const copies = Array.from(document.querySelectorAll('.md-viewer-body h2'))
        .filter((h) => /The far section/.test(h.textContent));
      for (const h of copies) {
        const viewport = h.closest('.md-page-viewport');
        const vp = viewport && viewport.getBoundingClientRect();
        const r = h.getBoundingClientRect();
        if (vp && r.height && r.top >= vp.top && r.bottom <= vp.bottom) {
          return { shown: true, landed: h.classList.contains('md-landing-target'), fromTop: Math.round(r.top - vp.top) };
        }
      }
      return { shown: false, landed: copies.some((h) => h.classList.contains('md-landing-target')) };
    });
    const inColumn = () => page.evaluate(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
    check('the linked doc is in the three columns', await inColumn());
    check('the far heading starts out of sight', !(await farHeading()).shown, await farHeading());
    await clickDocLink('a[href="#the-far-section"]', true);
    await sleep(1200); // the column scrolls there smoothly
    let far = await farHeading();
    check('in the three columns a #fragment link brings its heading to the top', far.shown && far.landed && far.fromTop >= 0 && far.fromTop <= 40, far);
    check('a #fragment link stays out of the browser', (await drainExternal()).length === 0);
    await clickDocLink('a[href="#nowhere"]', true);
    await sleep(500);
    const lacked = await page.evaluate(() => Array.from(document.querySelectorAll('body > div, .md-full-view-toast'))
      .map((el) => el.textContent).find((text) => /#nowhere/.test(text)) || '');
    check('a #fragment no heading has says so', /No heading here for #nowhere/.test(lacked), lacked);

    await page.locator('.md-full-view-bar button[data-view="pages"]').click();
    await page.waitForFunction(() => !document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
    await sleep(1200);
    await page.evaluate(() => {
      const pane = document.querySelector('.md-spread-pane.primary .md-page-viewport');
      pane.scrollTop = 0;
      pane.dispatchEvent(new Event('scroll'));
    });
    await sleep(600);
    check('on the pages the far heading is out of sight again', !(await farHeading()).shown, await farHeading());
    await clickDocLink('a[href="#the-far-section"]', true);
    await sleep(800);
    far = await farHeading();
    check('on the pages a #fragment link turns to its heading', far.shown && far.landed, far);

    // --- the app shell itself never navigates ---
    await page.evaluate(() => { window.location.href = 'https://example.com/host-nav'; });
    await sleep(1200);
    s = await state();
    check('app shell navigation blocked', isShell(s.windows[0]), s.windows);
    check('app shell navigation goes to the system browser',
      (await drainExternal()).includes('https://example.com/host-nav'));
  } finally {
    await app.close();
    if (reviewRepo) fs.rmSync(reviewRepo.repo, { recursive: true, force: true });
  }
  if (failures) throw new Error(`${failures} link-routing check(s) failed`);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
