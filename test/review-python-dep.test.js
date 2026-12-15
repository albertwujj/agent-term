// A review that cannot render for want of markdown-it-py offers to have the
// agent install it, and opens once the import works.
//
// The prompt asks for the setup guide's own step for reviews (docs/setup.md,
// "Install the terminal") and the import review.py makes, for the exact
// interpreter main found; if they drift, the agent installs something the
// renderer never imports. The offer (review-dep-offer.js) is driven here in a
// DOM: the ask, the wait, the open, and the ways out.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const {
  REVIEW_PYTHON_PACKAGE, REVIEW_PYTHON_MODULE, reviewDepInstallPrompt,
} = require('../src/review-python-dep');
const {
  offerReviewDepInstall, REVIEW_DEP_SETUP_URL, REVIEW_DEP_ASK_LABEL,
} = require('../src/review-dep-offer');

let testsPassed = 0, testsFailed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, ms = 1000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fn()) return true;
    await sleep(5);
  }
  return !!fn();
}

function installDom() {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
  global.window = dom.window;
  global.document = dom.window.document;
  return dom;
}
function uninstallDom() {
  delete global.window;
  delete global.document;
}

// An offer with recording stand-ins for main and the renderer.
function harness({ install = { ok: true }, installedAfter = Infinity, canOpen = () => true } = {}) {
  const calls = { install: 0, state: 0, opened: 0, receded: 0, links: [], errors: [] };
  const offer = offerReviewDepInstall({
    python: '/usr/bin/python3',
    prompt: reviewDepInstallPrompt('/usr/bin/python3'),
    top: '43px',
    requestInstall: async () => { calls.install++; return typeof install === 'function' ? install() : install; },
    depState: async () => { calls.state++; return { installed: calls.state >= installedAfter }; },
    onInstalled: () => { calls.opened++; },
    canOpen,
    recede: () => { calls.receded++; },
    openLink: (url) => calls.links.push(url),
    onError: (message) => calls.errors.push(message),
    pollMs: 5,
  });
  const strip = () => document.querySelector('.at-notice-standalone');
  const text = () => (strip() ? strip().querySelector('.at-notice-text').textContent : null);
  const button = () => (strip() ? strip().querySelector('.at-notice-action') : null);
  const click = (el) => el.dispatchEvent(new window.Event('click'));
  return { offer, calls, strip, text, button, click };
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

test("the prompt asks for the package setup installs for reviews, and the import review.py makes", () => {
  const setup = fs.readFileSync(path.join(__dirname, '..', 'docs', 'setup.md'), 'utf8');
  const at = setup.indexOf('### Install the terminal');
  assert.ok(at !== -1, 'docs/setup.md no longer has its "Install the terminal" step');
  const step = norm(setup.slice(at, setup.indexOf('\n### ', at + 1)));
  assert.ok(step.includes(`\`${REVIEW_PYTHON_PACKAGE}\``), 'the setup step no longer installs the package the prompt names');
  assert.ok(REVIEW_DEP_SETUP_URL.endsWith('docs/setup.md#install-the-terminal'), REVIEW_DEP_SETUP_URL);
  const review = fs.readFileSync(path.join(__dirname, '..', 'src', 'tools', 'review.py'), 'utf8');
  assert.ok(review.includes(`from ${REVIEW_PYTHON_MODULE} import MarkdownIt`), 'review.py no longer imports the module the probe checks');
  assert.ok(review.includes(`pip install ${REVIEW_PYTHON_PACKAGE}`), 'review.py no longer names the package the prompt installs');
});

test('the prompt asks for a setup requirement, and names the interpreter by its path', () => {
  const python = '/home/me/.pyenv/versions/3.12.4/bin/python3';
  const prompt = reviewDepInstallPrompt(python);
  assert.strictEqual(prompt, 'markdown-it-py is required for AgentTerm reviews and is not installed. '
    + `AgentTerm renders them with \`python3\` from a login bash's PATH: \`${python}\`. `
    + 'Install markdown-it-py for it.');
  assert.ok(!/\n/.test(prompt), 'one line, since it is pasted and submitted as one');
});

test('the offer names the interpreter, links the setup step, and carries the prompt it sends', async () => {
  installDom();
  const h = harness();
  assert.strictEqual(h.strip().style.top, '43px');
  assert.ok(h.text().startsWith('Reviews need markdown-it-py, which is not installed for /usr/bin/python3.'), h.text());
  const link = h.strip().querySelector('.at-notice-link');
  assert.strictEqual(link.textContent, 'setup');
  h.click(link);
  assert.deepStrictEqual(h.calls.links, [REVIEW_DEP_SETUP_URL]);
  assert.strictEqual(h.button().textContent, REVIEW_DEP_ASK_LABEL);
  assert.strictEqual(h.button().title, reviewDepInstallPrompt('/usr/bin/python3'));
  await sleep(30);
  assert.strictEqual(h.calls.state, 0, 'nothing is asked of the shell before the ask');
  h.offer.remove();
  uninstallDom();
});

test('the ask pastes the prompt, the band recedes, and the review opens once the import works', async () => {
  installDom();
  const h = harness({ installedAfter: 3 });
  h.click(h.button());
  assert.ok(await waitFor(() => /^Waiting for the agent to install markdown-it-py\./.test(h.text() || '')), h.text());
  assert.strictEqual(h.calls.install, 1);
  assert.strictEqual(h.button(), null, 'the ask is spent');
  assert.strictEqual(h.calls.receded, 1);
  assert.ok(await waitFor(() => h.calls.opened === 1), 'opened once the probe says installed');
  assert.ok(h.calls.state >= 3, h.calls.state);
  assert.strictEqual(h.strip(), null, 'the strip is gone');
  const asked = h.calls.state;
  await sleep(30);
  assert.strictEqual(h.calls.state, asked, 'and the wait has ended');
  assert.strictEqual(h.calls.opened, 1);
  uninstallDom();
});

test('an install that lands while the user types waits for them to stop', async () => {
  installDom();
  let typing = true;
  const h = harness({ installedAfter: 1, canOpen: () => !typing });
  h.click(h.button());
  await sleep(40);
  assert.strictEqual(h.calls.opened, 0, 'held while typing');
  assert.ok(h.strip(), 'the strip still waits');
  typing = false;
  assert.ok(await waitFor(() => h.calls.opened === 1));
  uninstallDom();
});

test('the ✕ cancels, before the ask or during the wait', async () => {
  installDom();
  let h = harness({ installedAfter: 1 });
  h.click(h.strip().querySelector('.at-notice-close'));
  assert.strictEqual(h.strip(), null);
  await sleep(30);
  assert.deepStrictEqual([h.calls.install, h.calls.state, h.calls.opened], [0, 0, 0]);

  h = harness({ installedAfter: Infinity });
  h.click(h.button());
  assert.ok(await waitFor(() => h.calls.state > 0));
  h.click(h.strip().querySelector('.at-notice-close'));
  const asked = h.calls.state;
  await sleep(30);
  assert.ok(h.calls.state <= asked + 1, 'the wait ends with the strip');
  assert.strictEqual(h.calls.opened, 0);
  uninstallDom();
});

test('an ask with no terminal to take it says so and stays on offer', async () => {
  installDom();
  const h = harness({ install: { ok: false, error: 'No active terminal process' } });
  h.click(h.button());
  assert.ok(await waitFor(() => h.calls.errors.length === 1));
  assert.deepStrictEqual(h.calls.errors, ['No active terminal process']);
  assert.ok(h.button() && !h.button().disabled, 'the ask can be made again');
  assert.ok(h.text().startsWith('Reviews need markdown-it-py'), h.text());
  assert.strictEqual(h.calls.receded, 0);
  h.offer.remove();
  uninstallDom();
});

test('installed by the time of the ask, the review opens at once', async () => {
  installDom();
  const h = harness({ install: { ok: true, installed: true } });
  h.click(h.button());
  assert.ok(await waitFor(() => h.calls.opened === 1));
  assert.strictEqual(h.strip(), null);
  assert.strictEqual(h.calls.state, 0, 'no wait');
  uninstallDom();
});

(async () => {
  console.log('review-python-dep');
  for (const [name, fn] of queue) {
    try {
      await fn();
      testsPassed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      testsFailed++;
      console.log(`  ✗ ${name}`);
      console.log(`      ${err.message}`);
    }
  }
  console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
  process.exit(testsFailed > 0 ? 1 : 0);
})();
