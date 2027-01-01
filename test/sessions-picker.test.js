const assert = require('assert');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});

global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
window.pty = { pickerBringForward: () => {} };

const { createPicker } = require('../src/sessions-picker');

let testsPassed = 0;
let testsFailed = 0;

function resetDom() {
  document.body.innerHTML = '';
}

async function test(name, fn) {
  resetDom();
  try { await fn(); testsPassed++; console.log(`  ✓ ${name}`); }
  catch (err) {
    testsFailed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  } finally {
    resetDom();
  }
}

function key(el, keyName, init = {}) {
  const event = new window.KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  el.dispatchEvent(event);
  return event;
}

function input(el, value) {
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function wait(ms = 0) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

console.log('sessions-picker');

(async () => {

await test('renders deduped AI title segments once', () => {
  const picker = createPicker({
    sessions: [{
      id: 1,
      cli: 'claude',
      title: '✳ Claude Code · Debug failing build at CI pipeline · Debug failing build at CI pipeline',
      prompt: 'and other docs in ai/',
      touchedAt: Date.now(),
    }],
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });

  const titleLines = [...document.querySelectorAll('.at-picker-title-line')];
  assert.strictEqual(titleLines.length, 1);
  assert.strictEqual(titleLines[0].textContent.trim(), 'Debug failing build at CI pipeline');
  assert.ok(!titleLines[0].textContent.includes('Claude Code'));

  picker.destroy();
});

await test('suppresses spinner-only app titles', () => {
  const picker = createPicker({
    sessions: [{
      id: 2,
      cli: 'codex',
      title: '⠦ agent-term',
      prompt: 'there should be code to dedup messages from ai',
      touchedAt: Date.now(),
    }],
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });

  assert.strictEqual(document.querySelectorAll('.at-picker-title-line').length, 0);

  picker.destroy();
});

// Codex's supported title is "codex | <thread>" — the app field is how we
// tell a real conversation name from its default project label, but it is
// scaffolding, not part of the name the user reads or searches for.
await test('drops the Codex app field from the title line and from search', () => {
  const picker = createPicker({
    sessions: [{
      id: 3,
      cli: 'codex',
      title: 'codex | Investigate WSL launch failures',
      prompt: 'why does the pty never come up under wsl',
      touchedAt: Date.now(),
    }],
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });

  const titleLines = [...document.querySelectorAll('.at-picker-title-line')];
  assert.strictEqual(titleLines.length, 1);
  assert.strictEqual(titleLines[0].textContent.trim(), 'Investigate WSL launch failures');

  input(document.querySelector('.at-picker-input'), 'investigate wsl');
  assert.strictEqual(document.querySelectorAll('.at-picker-title-line').length, 1);

  picker.destroy();
});

await test('Delete and Backspace leave the session list alone', () => {
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', prompt: 'first', touchedAt: 2 },
      { id: 2, cli: 'codex', prompt: 'second', touchedAt: 1 },
    ],
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');

  key(el, 'Delete');
  key(el, 'Backspace');

  assert.deepStrictEqual(picker._state().visibleRows.map(s => s.id), [1, 2]);

  picker.destroy();
});

await test('visible search matches all query words in row text', () => {
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', title: 'Billing alert', prompt: 'Investigate webhook retry failures', touchedAt: 3 },
      { id: 2, cli: 'codex', title: 'Billing alert', prompt: 'Investigate invoice retry failures', touchedAt: 2 },
      { id: 3, cli: 'claude', title: 'Webhook alert', prompt: 'Investigate retry failures', touchedAt: 1 },
    ],
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');

  input(el, 'billing webhook');

  assert.deepStrictEqual(picker._state().visibleRows.map(s => s.id), [1]);
  const marks = [...document.querySelectorAll('.at-picker-row[data-id="1"] mark')]
    .map(mark => mark.textContent.toLowerCase());
  assert.deepStrictEqual(marks.sort(), ['billing', 'webhook']);

  picker.destroy();
});

await test('deep search stat opens same-row hidden prompt match picker', async () => {
  let pickedId = null;
  let startedSearch = null;
  let cancelledSearch = null;
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', title: 'Checkout retry work', prompt: 'Fix checkout retry logic', touchedAt: 2 },
      { id: 2, cli: 'codex', prompt: 'Unrelated task', touchedAt: 1 },
    ],
    startHiddenPromptSearch: (payload) => { startedSearch = payload; },
    cancelHiddenPromptSearch: (requestId) => { cancelledSearch = requestId; },
    deepSearchDebounceMs: 0,
    onPick: (id) => { pickedId = id; },
    onStartNew: () => {},
    onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');

  input(el, 'billing webhook');
  await wait(5);
  assert.ok(startedSearch);

  picker.handleHiddenSearchProgress({
    requestId: startedSearch.requestId,
    query: 'billing webhook',
    done: false,
    matchCount: 2,
    sessions: [{
      id: 1,
      cli: 'claude',
      title: 'Checkout retry work',
      prompt: 'Fix checkout retry logic',
      touchedAt: 2,
      hiddenMatchCount: 2,
      hiddenMatches: [
        { text: 'webhook retries fail for billing after 409', ranges: [{ start: 0, end: 7 }, { start: 25, end: 32 }], t: 1 },
        { text: 'retry billing webhook from dead-letter queue', ranges: [{ start: 6, end: 13 }, { start: 14, end: 21 }], t: 2 },
      ],
    }],
  });

  const stat = document.querySelector('.at-picker-hidden-stat');
  assert.ok(stat);
  assert.strictEqual(stat.textContent, '2+ hidden prompt matches');

  stat.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));

  assert.strictEqual(picker._state().mode, 'deep');
  assert.deepStrictEqual(picker._state().visibleRows.map(s => s.id), [1]);
  assert.ok(document.body.textContent.includes('Fix checkout retry logic'));
  assert.ok(document.body.textContent.includes('Hidden prompt matches for billing webhook — 2+ matches'));
  const evidence = [...document.querySelectorAll('.at-picker-hidden-match-line')];
  assert.strictEqual(evidence.length, 2);
  assert.ok(evidence[0].textContent.includes('webhook retries fail for billing after 409'));
  assert.ok(evidence[1].textContent.includes('retry billing webhook from dead-letter queue'));

  key(el, 'Enter');
  assert.strictEqual(pickedId, 1);
  assert.strictEqual(cancelledSearch, startedSearch.requestId);

  picker.destroy();
});

await test('finished deep search removes progressive plus marker', async () => {
  let startedSearch = null;
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', title: 'Checkout retry work', prompt: 'Fix checkout retry logic', touchedAt: 2 },
    ],
    startHiddenPromptSearch: (payload) => { startedSearch = payload; },
    deepSearchDebounceMs: 0,
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');

  input(el, 'billing webhook');
  await wait(5);
  assert.ok(startedSearch);

  picker.handleHiddenSearchProgress({
    requestId: startedSearch.requestId,
    query: 'billing webhook',
    done: false,
    matchCount: 2,
    sessions: [{
      id: 1,
      cli: 'claude',
      title: 'Checkout retry work',
      prompt: 'Fix checkout retry logic',
      touchedAt: 2,
      hiddenMatchCount: 2,
      hiddenMatches: [
        { text: 'webhook retries fail for billing after 409', ranges: [{ start: 0, end: 7 }, { start: 25, end: 32 }], t: 1 },
        { text: 'retry billing webhook from dead-letter queue', ranges: [{ start: 6, end: 13 }, { start: 14, end: 21 }], t: 2 },
      ],
    }],
  });

  const stat = document.querySelector('.at-picker-hidden-stat');
  assert.ok(stat);
  stat.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));

  assert.ok(document.body.textContent.includes('Hidden prompt matches for billing webhook — 2+ matches'));

  picker.handleHiddenSearchProgress({
    requestId: startedSearch.requestId,
    query: 'billing webhook',
    done: true,
    matchCount: 2,
    sessions: [],
  });
  assert.ok(document.body.textContent.includes('Hidden prompt matches for billing webhook — 2 matches'));

  picker.destroy();
});

await test('no visible match reports hidden-search progress and final empty state', async () => {
  let startedSearch = null;
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', prompt: 'Fix checkout retry logic', touchedAt: 2 },
    ],
    startHiddenPromptSearch: (payload) => { startedSearch = payload; },
    deepSearchDebounceMs: 0,
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');

  input(el, 'booo');
  await wait(5);

  let heading = document.querySelector('.at-picker-divider');
  assert.ok(heading);
  assert.strictEqual(heading.textContent, 'No visible matches for booo — searching hidden prompts');

  picker.handleHiddenSearchProgress({
    requestId: startedSearch.requestId,
    query: 'booo',
    done: true,
    matchCount: 0,
    sessions: [],
  });

  heading = document.querySelector('.at-picker-divider');
  assert.ok(heading);
  assert.strictEqual(heading.textContent, 'No visible or hidden matches for booo');

  picker.destroy();
});

await test('stale hidden-search progress is ignored after query changes', async () => {
  const starts = [];
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', prompt: 'Fix checkout retry logic', touchedAt: 2 },
    ],
    startHiddenPromptSearch: (payload) => { starts.push(payload); },
    deepSearchDebounceMs: 0,
    onPick: () => {},
    onStartNew: () => {},
    onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');

  input(el, 'billing');
  await wait(5);
  input(el, 'webhook');
  await wait(5);

  picker.handleHiddenSearchProgress({
    requestId: starts[0].requestId,
    query: 'billing',
    done: false,
    matchCount: 1,
    sessions: [{
      id: 1,
      cli: 'claude',
      prompt: 'Fix checkout retry logic',
      touchedAt: 2,
      hiddenMatchCount: 1,
      hiddenMatches: [{ text: 'billing hidden prompt', ranges: [{ start: 0, end: 7 }], t: 1 }],
    }],
  });

  assert.strictEqual(document.querySelector('.at-picker-hidden-stat'), null);

  picker.handleHiddenSearchProgress({
    requestId: starts[1].requestId,
    query: 'webhook',
    done: false,
    matchCount: 1,
    sessions: [{
      id: 1,
      cli: 'claude',
      prompt: 'Fix checkout retry logic',
      touchedAt: 2,
      hiddenMatchCount: 1,
      hiddenMatches: [{ text: 'webhook hidden prompt', ranges: [{ start: 0, end: 7 }], t: 1 }],
    }],
  });

  const stat = document.querySelector('.at-picker-hidden-stat');
  assert.ok(stat);
  assert.strictEqual(stat.textContent, '1+ hidden prompt match');

  picker.destroy();
});

await test('the start directory sits above the input and holds still while typing', () => {
  const picker = createPicker({
    sessions: [],
    cwd: '/Users/dev/projects/agent-term',
    onPick: () => {}, onStartNew: () => {}, onClose: () => {},
  });
  const line = document.querySelector('.at-picker-modal > .at-picker-cwd');
  assert.ok(line, 'cwd line rendered above the input');
  assert.strictEqual(line.nextElementSibling.className, 'at-picker-input');
  assert.strictEqual(line.querySelector('.at-picker-cwd-parent').textContent, '/Users/dev/projects/');
  assert.strictEqual(line.querySelector('.at-picker-cwd-name').textContent, 'agent-term');
  assert.strictEqual(line.getAttribute('title'), '/Users/dev/projects/agent-term');

  input(document.querySelector('.at-picker-input'), 'cl');
  assert.ok(document.querySelector('.at-picker-row-new .at-picker-newlabel').textContent.includes('claude'));
  assert.ok(document.querySelector('.at-picker-modal > .at-picker-cwd'));
  input(document.querySelector('.at-picker-input'), 'make test');
  assert.ok(document.querySelector('.at-picker-row-new .at-picker-newlabel').textContent.includes('Run make test'));
  assert.ok(document.querySelector('.at-picker-modal > .at-picker-cwd'));
  picker.destroy();
});

await test('no cwd line when no start dir is known', () => {
  const picker = createPicker({
    sessions: [],
    onPick: () => {}, onStartNew: () => {}, onClose: () => {},
  });
  assert.strictEqual(document.querySelector('.at-picker-cwd'), null);
  picker.destroy();
});

const openSessionFixture = () => [
  { id: 1, cli: 'claude', prompt: 'alpha in an open window', touchedAt: 3, isActive: true },
  { id: 2, cli: 'codex', prompt: 'alpha resumable', touchedAt: 2 },
];

// Runs fn with pickerBringForward recording its ids, and hands them over.
function recordingBringForward(fn) {
  const ids = [];
  const original = window.pty.pickerBringForward;
  window.pty.pickerBringForward = (id) => { ids.push(id); };
  try { fn(ids); } finally { window.pty.pickerBringForward = original; }
}

await test('moving to an open session and pressing Enter brings its window forward', () => {
  recordingBringForward((ids) => {
    let picked = null;
    let closed = 0;
    const picker = createPicker({
      sessions: openSessionFixture(),
      activeIds: [1],
      onPick: (id) => { picked = id; }, onStartNew: () => {}, onClose: () => { closed++; },
    });
    const el = document.querySelector('.at-picker-input');
    assert.strictEqual(document.querySelector('.at-picker-row-selected').dataset.id, '2');
    key(el, 'ArrowUp');
    const selected = document.querySelector('.at-picker-row-selected');
    assert.strictEqual(selected.dataset.id, '1');
    assert.ok(selected.querySelector('.at-picker-active-badge'));
    key(el, 'Enter');
    assert.deepStrictEqual(ids, [1]);
    assert.strictEqual(picked, null);
    assert.strictEqual(closed, 1);
    picker.destroy();
  });
});

await test('clicking an open session brings its window forward', () => {
  recordingBringForward((ids) => {
    let picked = null;
    let closed = 0;
    const picker = createPicker({
      sessions: openSessionFixture(),
      activeIds: [1],
      onPick: (id) => { picked = id; }, onStartNew: () => {}, onClose: () => { closed++; },
    });
    document.querySelector('.at-picker-row[data-id="1"]').click();
    assert.deepStrictEqual(ids, [1]);
    assert.strictEqual(picked, null);
    assert.strictEqual(closed, 1);
    picker.destroy();
  });
});

await test('with only open sessions, Enter right away brings the top one forward', () => {
  recordingBringForward((ids) => {
    const picker = createPicker({
      sessions: [openSessionFixture()[0]],
      activeIds: [1],
      onPick: () => {}, onStartNew: () => {}, onClose: () => {},
    });
    key(document.querySelector('.at-picker-input'), 'Enter');
    assert.deepStrictEqual(ids, [1]);
    picker.destroy();
  });
});

await test('a re-render leaves the selection on the open session the user moved to', async () => {
  let search = null;
  const picker = createPicker({
    sessions: openSessionFixture(),
    activeIds: [1],
    startHiddenPromptSearch: (payload) => { search = payload; },
    cancelHiddenPromptSearch: () => {},
    deepSearchDebounceMs: 0,
    onPick: () => {}, onStartNew: () => {}, onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');
  input(el, 'alpha');
  await wait(5);
  key(el, 'ArrowDown');
  assert.strictEqual(document.querySelector('.at-picker-row-selected').dataset.id, '1');
  picker.handleHiddenSearchProgress({
    requestId: search.requestId, query: 'alpha', done: true, matchCount: 0, sessions: [],
  });
  assert.strictEqual(document.querySelector('.at-picker-row-selected').dataset.id, '1');
  input(el, 'alph');
  assert.strictEqual(document.querySelector('.at-picker-row-selected').dataset.kind, 'new');
  picker.destroy();
});

await test('nothing typed: no start row, most recent session without a window selected, Enter resumes it', () => {
  let picked = null;
  const picker = createPicker({
    sessions: [
      { id: 1, cli: 'claude', prompt: 'newest but active elsewhere', touchedAt: 3, isActive: true },
      { id: 2, cli: 'codex', prompt: 'most recent resumable', touchedAt: 2 },
      { id: 3, cli: 'claude', prompt: 'older', touchedAt: 1 },
    ],
    activeIds: [1],
    onPick: (id) => { picked = id; }, onStartNew: () => {}, onClose: () => {},
  });
  assert.strictEqual(document.querySelector('.at-picker-row-new'), null);
  const selected = document.querySelector('.at-picker-row-selected');
  assert.strictEqual(selected.dataset.id, '2');
  key(document.querySelector('.at-picker-input'), 'Enter');
  assert.strictEqual(picked, 2);
  picker.destroy();
});

await test('typing brings row 0 back and selects it', () => {
  let started = null;
  const picker = createPicker({
    sessions: [{ id: 1, cli: 'claude', prompt: 'older', touchedAt: 1 }],
    onPick: () => {}, onStartNew: (cli) => { started = cli; }, onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');
  input(el, 'cod');
  const rows = [...document.querySelectorAll('.at-picker-row')];
  assert.strictEqual(rows[0].dataset.kind, 'new');
  assert.ok(rows[0].classList.contains('at-picker-row-selected'));
  key(el, 'Enter');
  assert.strictEqual(started, 'codex');
  picker.destroy();
});

await test('options typed after the CLI name ride on the launch, and Tab completes the name alone', () => {
  let started = null;
  const picker = createPicker({
    sessions: [],
    onPick: () => {}, onStartNew: (command, opts) => { started = [command, opts]; }, onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');
  input(el, 'cl --resume');
  const label = document.querySelector('.at-picker-row-new .at-picker-newlabel');
  assert.strictEqual(label.querySelector('strong').textContent, 'cl');
  assert.strictEqual(label.querySelector('code').textContent, '--resume');
  assert.ok(label.textContent.includes('Start new claude session'));
  key(el, 'Tab');
  assert.strictEqual(el.value, 'claude --resume');
  key(el, 'Enter');
  assert.deepStrictEqual(started, ['claude --resume', { typeOnly: false }]);
  picker.destroy();
});

await test('Shift+Enter asks for the line typed into the shell, not run', () => {
  let started = null;
  const picker = createPicker({
    sessions: [],
    onPick: () => {}, onStartNew: (command, opts) => { started = [command, opts]; }, onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');
  input(el, 'codex');
  key(el, 'Enter', { shiftKey: true });
  assert.deepStrictEqual(started, ['codex', { typeOnly: true }]);
  assert.ok([...document.querySelectorAll('.at-picker-footer span')].some(s => s.textContent === '⇧↵ add options'));
  picker.destroy();
});

await test('an invocation known in full is a launch; a shell command stays a Run row', () => {
  let started = null;
  const picker = createPicker({
    sessions: [],
    onPick: () => {}, onStartNew: (command) => { started = command; }, onClose: () => {},
  });
  const el = document.querySelector('.at-picker-input');
  input(el, 'gh copilot');
  assert.ok(document.querySelector('.at-picker-row-new .at-picker-newlabel').textContent.includes('Start new copilot session'));
  key(el, 'Enter');
  assert.strictEqual(started, 'gh copilot');
  input(el, 'cd ~/repo');
  const label = document.querySelector('.at-picker-row-new .at-picker-newlabel');
  assert.strictEqual(label.querySelector('code').textContent, 'cd ~/repo');
  assert.ok(label.textContent.startsWith('+ Run'));
  key(el, 'Enter');
  assert.strictEqual(started, 'cd ~/repo');
  picker.destroy();
});

await test('Enter with nothing typed and no sessions leaves the picker like Esc', () => {
  let closed = 0;
  const picker = createPicker({
    sessions: [],
    onPick: () => {}, onStartNew: () => {}, onClose: () => { closed++; },
  });
  key(document.querySelector('.at-picker-input'), 'Enter');
  assert.strictEqual(closed, 1);
  picker.destroy();
});

await test('the last-prompt line is dropped when the identity already shows that prompt', async () => {
  const handle = createPicker({
    sessions: [{
      id: 8, cli: 'claude',
      prompt: 'generate more · also, stories site is down',
      identityParts: ['generate more', 'also, stories site is down'],
      lastPrompt: 'also, stories site is down',
      touchedAt: 2,
    }],
  });
  const row = document.querySelector('.at-picker-row[data-kind="past"]');
  assert.ok(row);
  assert.strictEqual(row.querySelector('.at-picker-prompt-line').textContent, 'generate more · also, stories site is down');
  assert.strictEqual(row.querySelector('.at-picker-last-line'), null);
  handle.destroy();
});

await test('typing finds a session by any of its pages, and by a paste its name leaves out, and the row says by what', async () => {
  const handle = createPicker({
    sessions: [
      { id: 1, cli: 'claude', prompt: 'why does the retry loop spin', touchedAt: 3, beforeName: ['TypeError\n  at retry (queue.js:12)'],
        pages: [{ url: 'https://gerrit.example.com/c/build/+/654321', title: '' }, { url: 'https://gerrit.example.com/c/build/+/123456', title: 'Fix the parser' }] },
      { id: 2, cli: 'claude', prompt: 'review this', touchedAt: 2,
        identityParts: ['https://gerrit.example.com/c/build/+/777888 review this'] },
      { id: 3, cli: 'claude', prompt: 'something else', touchedAt: 1 },
    ],
  });
  const input = document.querySelector('.at-picker-input');
  const found = (text) => {
    input.value = text;
    input.dispatchEvent(new window.Event('input'));
    return [...document.querySelectorAll('.at-picker-row[data-kind="past"] .at-picker-prompt-line')].map((el) => el.textContent);
  };
  assert.deepStrictEqual(found('123456'), ['why does the retry loop spin']);
  assert.deepStrictEqual(found('fix parser'), ['why does the retry loop spin'], 'by its title too');
  assert.deepStrictEqual(found('777888'), ['review this']);
  const why = (text) => { found(text); return [...document.querySelectorAll('.at-picker-row[data-kind="past"] .at-picker-match-text')].map((el) => el.innerHTML.replace(/<mark[^>]*>(.*?)<\/mark>/g, '[$1]')); };
  assert.deepStrictEqual(why('654321'), ['https://gerrit.example.com/c/build/+/[654321]']);
  assert.deepStrictEqual(why('fix 123456'), ['[Fix] the parser — https://gerrit.example.com/c/build/+/[123456]'], 'one line where it has both');
  assert.deepStrictEqual(why('parser 654321').length, 2);
  assert.deepStrictEqual(why('777888'), ['https://gerrit.example.com/c/build/+/[777888] review this']);
  assert.deepStrictEqual([found('queue.js'), why('queue.js')], [['why does the retry loop spin'], ['TypeError at retry ([queue.js]:12)']], 'a paste of its own, sent before the words');
  assert.deepStrictEqual(why('retry loop'), [], 'none for what the row shows');
  assert.deepStrictEqual(why(''), []);
  handle.destroy();
});

await test('a first prompt with none of the user\'s words is there in grey, as no name', async () => {
  const handle = createPicker({
    sessions: [
      { id: 1, cli: 'claude', prompt: 'TypeError: x is undefined', named: false, identityParts: ['TypeError: x is undefined'], touchedAt: 2 },
      { id: 2, cli: 'claude', prompt: 'review this', named: true, touchedAt: 1 },
    ],
  });
  const lines = [...document.querySelectorAll('.at-picker-row[data-kind="past"] .at-picker-prompt-line')];
  assert.deepStrictEqual(lines.map((el) => [el.textContent, el.classList.contains('at-picker-unnamed')]), [['TypeError: x is undefined', true], ['review this', false]]);
  handle.destroy();
});

await test('the last-prompt line stays for a prompt past the identity', async () => {
  const handle = createPicker({
    sessions: [{
      id: 8, cli: 'claude',
      prompt: 'generate more · also, stories site is down',
      identityParts: ['generate more', 'also, stories site is down'],
      lastPrompt: 'what about the gems site',
      touchedAt: 2,
    }],
  });
  const row = document.querySelector('.at-picker-row[data-kind="past"]');
  assert.ok(row.querySelector('.at-picker-last-line'));
  assert.ok(row.querySelector('.at-picker-last-line').textContent.includes('what about the gems site'));
  handle.destroy();
});

await test('a session without identityParts still hides a last prompt equal to the prompt', async () => {
  const handle = createPicker({
    sessions: [{ id: 1, cli: 'claude', prompt: 'Fix checkout retry logic', lastPrompt: 'Fix checkout retry logic', touchedAt: 2 }],
  });
  const row = document.querySelector('.at-picker-row[data-kind="past"]');
  assert.strictEqual(row.querySelector('.at-picker-last-line'), null);
  handle.destroy();
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);

})();
