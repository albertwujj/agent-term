const assert = require('assert');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});

global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;

const { createViewerSelector } = require('../src/viewer-selector');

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

function key(el, keyName, modifiers = {}) {
  const event = new window.KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  el.dispatchEvent(event);
  return event;
}

function input(el, value) {
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
}

const ENTRIES = [
  { kind: 'md', key: '/home/user/notes/design.md' },
  { kind: 'url', key: 'https://code.example.com/c/repo/+/42' },
  { kind: 'review', key: 'review:///home/user/pkg/review.md' },
  { kind: 'url', key: 'file:///home/user/report.html' },
];

console.log('viewer-selector');

(async () => {

await test('renders every entry with kind tags, newest first', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });

  const rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.strictEqual(rows.length, 4);
  assert.ok(rows[0].textContent.includes('/home/user/notes/design.md'));
  const tags = rows.map(r => r.querySelector('.at-vsel-tag').textContent);
  assert.deepStrictEqual(tags, ['md', 'web', 'review', 'html']);

  selector.destroy();
});

await test('filter matches any part of the key and highlights it', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });
  const el = document.querySelector('.at-vsel-input');

  input(el, 'code');

  const rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].querySelector('mark.at-vsel-match').textContent, 'code');

  selector.destroy();
});

await test('space is AND: "read .md" narrows to README.md', () => {
  const selector = createViewerSelector({
    entries: [...ENTRIES, { kind: 'md', key: '/Users/developer/agent-term/README.md' }],
    onPick: () => {},
  });
  const el = document.querySelector('.at-vsel-input');

  input(el, 'read .md');

  assert.deepStrictEqual(
    selector._state().visibleRows.map(e => e.key),
    ['/Users/developer/agent-term/README.md']
  );

  selector.destroy();
});

await test('multiple terms intersect like the sessions picker filter', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });
  const el = document.querySelector('.at-vsel-input');

  input(el, 'user .md');

  assert.deepStrictEqual(
    selector._state().visibleRows.map(e => e.key),
    ['/home/user/notes/design.md', 'review:///home/user/pkg/review.md']
  );

  selector.destroy();
});

await test('a filter with no matches shows the empty heading', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });
  const el = document.querySelector('.at-vsel-input');

  input(el, 'zzz');

  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 0);
  assert.ok(document.querySelector('.at-vsel-divider').textContent.includes('No viewers match'));

  selector.destroy();
});

await test('Enter picks the selected entry', () => {
  let picked = null;
  const selector = createViewerSelector({ entries: ENTRIES, onPick: (entry) => { picked = entry; } });
  const el = document.querySelector('.at-vsel-input');

  key(el, 'ArrowDown');
  key(el, 'Enter');

  assert.deepStrictEqual(picked, { kind: 'url', key: 'https://code.example.com/c/repo/+/42' });

  selector.destroy();
});

await test('click picks the clicked entry', () => {
  let picked = null;
  const selector = createViewerSelector({ entries: ENTRIES, onPick: (entry) => { picked = entry; } });

  document.querySelectorAll('.at-vsel-row')[1].dispatchEvent(
    new window.MouseEvent('click', { bubbles: true })
  );

  assert.deepStrictEqual(picked, { kind: 'url', key: 'https://code.example.com/c/repo/+/42' });

  selector.destroy();
});

await test('the open viewer is the first row, marked, and the selection starts on what is not in front of the user', () => {
  const start = (current, entries = ENTRIES.map((e, i) => ({ ...e, viewed: i < 3 }))) => {
    let picked = null;
    const selector = createViewerSelector({ entries, current, onPick: (entry) => { picked = entry; } });
    const rows = [...document.querySelectorAll('.at-vsel-row')];
    const marks = rows.map((r) => (r.querySelector('.at-vsel-state') || { textContent: '' }).textContent);
    key(document.querySelector('.at-vsel-input'), 'Enter');
    selector.destroy();
    return { keys: rows.map((r) => r.querySelector('.at-vsel-key').textContent), marks, picked };
  };
  const all = ENTRIES.map((e) => e.key);

  const looking = start({ ...ENTRIES[0], hidden: false, inSight: true });
  assert.deepStrictEqual(looking, { keys: all, marks: ['open', '', '', ''], picked: ENTRIES[1] });

  const rolledUp = start({ ...ENTRIES[0], hidden: true, inSight: false });
  assert.deepStrictEqual(rolledUp, { keys: all, marks: ['hidden', '', '', ''], picked: { ...ENTRIES[0], open: true } });

  // Asked for in the Chrome panel: open in the window, and not in front of the user.
  const elsewhere = start({ ...ENTRIES[0], hidden: false, inSight: false });
  assert.deepStrictEqual(elsewhere, { keys: all, marks: ['open', '', '', ''], picked: { ...ENTRIES[0], open: true } });

  // First wherever its entry is.
  assert.deepStrictEqual(start({ ...ENTRIES[2], hidden: true, inSight: false }).keys, [all[2], all[0], all[1], all[3]]);
});

await test('a filter keeps the selection off the viewer in front of the user, unless it is the one match', () => {
  const selector = createViewerSelector({
    entries: [{ kind: 'md', key: '/r/plan.md', viewed: true }, { kind: 'md', key: '/r/plan-2.md', viewed: true }, { kind: 'md', key: '/r/notes.md', viewed: true }],
    current: { kind: 'md', key: '/r/plan.md', hidden: false, inSight: true },
    onPick: () => {},
  });
  const el = document.querySelector('.at-vsel-input');
  const at = (text) => { input(el, text); const { selectedIndex, visibleRows } = selector._state(); return visibleRows[selectedIndex].key; };
  assert.strictEqual(at('plan'), '/r/plan-2.md');
  assert.strictEqual(at('plan.'), '/r/plan.md');
  assert.strictEqual(at('notes'), '/r/notes.md');
  assert.strictEqual(at(''), '/r/plan-2.md');
  selector.destroy();
});

await test('opened viewers sit above printed candidates under their own headings, counted when filtering', () => {
  const selector = createViewerSelector({
    entries: [
      { kind: 'md', key: '/home/user/notes/b.md', viewed: true },
      { kind: 'md', key: '/home/user/notes/a.md', viewed: true },
      { kind: 'url', key: 'https://example.com/printed' },
      { kind: 'md', key: '/home/user/notes/printed.md' },
    ],
    onPick: () => {},
  });
  const el = document.querySelector('.at-vsel-input');
  const dividers = () => [...document.querySelectorAll('.at-vsel-divider')].map((d) => d.textContent);

  assert.deepStrictEqual(dividers(), ['Recent viewers', 'Printed in the terminal']);
  assert.deepStrictEqual(
    selector._state().visibleRows.map((e) => e.key),
    ['/home/user/notes/b.md', '/home/user/notes/a.md', 'https://example.com/printed', '/home/user/notes/printed.md']
  );

  input(el, '.md');
  assert.deepStrictEqual(dividers(), ['Recent viewers — 2 matching .md', 'Printed in the terminal — 1 matching .md']);
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 3);

  input(el, 'example');
  assert.deepStrictEqual(dividers(), ['Printed in the terminal — 1 matching example']);
  key(el, 'ArrowDown');
  assert.strictEqual(selector._state().selectedIndex, 0);

  selector.destroy();
});

await test('with only the open viewer known, the list says there is no other viewer', () => {
  const selector = createViewerSelector({
    entries: [{ ...ENTRIES[0], viewed: true }],
    current: { ...ENTRIES[0], hidden: false, inSight: true },
    onPick: () => {},
    startDiskSearch: () => {},
  });
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 1);
  assert.strictEqual(selector._state().selectedIndex, 0);
  assert.deepStrictEqual(
    [...document.querySelectorAll('.at-vsel-divider')].map((d) => d.textContent),
    ['Recent viewers', 'No other viewers · type a name to find one on disk']
  );
  selector.destroy();
});

await test('Delete removes the selected entry and reports it', () => {
  let removed = null;
  const selector = createViewerSelector({
    entries: ENTRIES,
    onPick: () => {},
    onRemove: (entry) => { removed = entry; },
  });
  const el = document.querySelector('.at-vsel-input');

  key(el, 'Delete');

  assert.deepStrictEqual(removed, { kind: 'md', key: '/home/user/notes/design.md' });
  assert.strictEqual(selector._state().visibleRows.length, 3);

  selector.destroy();
});

await test('Backspace removes only when the filter is empty', () => {
  let removed = null;
  const selector = createViewerSelector({
    entries: ENTRIES,
    onPick: () => {},
    onRemove: (entry) => { removed = entry; },
  });
  const el = document.querySelector('.at-vsel-input');

  input(el, 'md');
  key(el, 'Backspace');
  assert.strictEqual(removed, null);

  input(el, '');
  key(el, 'Backspace');
  assert.deepStrictEqual(removed, { kind: 'md', key: '/home/user/notes/design.md' });

  selector.destroy();
});

await test('Escape closes via onClose', () => {
  let closed = false;
  const selector = createViewerSelector({
    entries: ENTRIES,
    onPick: () => {},
    onClose: () => { closed = true; },
  });
  const el = document.querySelector('.at-vsel-input');

  key(el, 'Escape');
  assert.strictEqual(closed, true);

  selector.destroy();
});

await test('Tab and Shift+Tab move the selection instead of leaving the modal', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });
  const el = document.querySelector('.at-vsel-input');

  key(el, 'Tab');
  assert.strictEqual(selector._state().selectedIndex, 1);
  key(el, 'Tab', { shiftKey: true });
  assert.strictEqual(selector._state().selectedIndex, 0);

  selector.destroy();
});

await test('arrow navigation wraps around the visible rows', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });
  const el = document.querySelector('.at-vsel-input');

  key(el, 'ArrowUp');
  assert.strictEqual(selector._state().selectedIndex, 3);
  key(el, 'ArrowDown');
  assert.strictEqual(selector._state().selectedIndex, 0);

  selector.destroy();
});

await test('overlay carries the modal marker document-level Esc handlers yield to', () => {
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {} });
  const overlay = document.querySelector('.at-vsel-overlay');
  assert.ok(overlay.classList.contains('at-modal-overlay'));
  selector.destroy();
});

// ---- on-disk section ----

const DISK_CTX = { cwd: '/Users/u/repo', home: '/Users/u' };
// The walk's payload: one { path, modified } per hit, already newest first.
const F = (...paths) => paths.map((path) => ({ path, modified: 0 }));

function diskSpy() {
  const calls = [];
  const cancels = [];
  return {
    calls,
    cancels,
    startDiskSearch: (payload) => calls.push(payload),
    cancelDiskSearch: (requestId) => cancels.push(requestId),
  };
}

function progress(selector, spy, extra) {
  selector.handleDiskSearchProgress({ requestId: spy.calls[0].requestId, ...DISK_CTX, ...extra });
}

await test('opens with no entries and says the disk is one typed name away', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: [], onPick: () => {}, ...spy });
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 0);
  assert.strictEqual(
    document.querySelector('.at-vsel-divider').textContent,
    'No viewers yet · type a name to find one on disk'
  );
  selector.destroy();

  const plain = createViewerSelector({ entries: [], onPick: () => {} });
  assert.strictEqual(document.querySelector('.at-vsel-divider').textContent, 'No viewers yet');
  plain.destroy();
});

await test('three typed characters start the disk walk, once per open', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {}, ...spy });
  const el = document.querySelector('.at-vsel-input');

  input(el, 're');
  assert.strictEqual(spy.calls.length, 0);
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider'), null);

  input(el, 'red');
  assert.strictEqual(spy.calls.length, 1);
  assert.ok(/^disk-/.test(spy.calls[0].requestId));
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — searching…');

  input(el, 'reddit');
  assert.strictEqual(spy.calls.length, 1);

  selector.destroy();
});

await test('disk rows land under the known rows, labelled by tier and filtered by the term', () => {
  const spy = diskSpy();
  let picked = null;
  const selector = createViewerSelector({ entries: ENTRIES, onPick: (e) => { picked = e; }, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'reddit');

  progress(selector, spy, {
    done: false, tier: 'cwd',
    files: F('/Users/u/repo/docs/reddit-post.md', '/Users/u/repo/README.md'),
  });
  let rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.deepStrictEqual(rows.map((r) => r.querySelector('.at-vsel-key').textContent), ['docs/reddit-post.md']);
  assert.strictEqual(
    document.querySelector('.at-vsel-disk-divider').textContent,
    'On disk — 1 matching reddit · searching…'
  );

  progress(selector, spy, {
    done: false, tier: 'siblings',
    files: F('/Users/u/launch/reddit-notes.md', '/Users/u/other/nothing.md'),
  });
  progress(selector, spy, { done: true, tier: null, files: [] });
  rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.deepStrictEqual(
    rows.map((r) => r.querySelector('.at-vsel-key').textContent),
    ['docs/reddit-post.md', '~/launch/reddit-notes.md']
  );
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 2 matching reddit');
  assert.strictEqual(rows[1].querySelector('mark.at-vsel-match').textContent, 'reddit');

  key(el, 'ArrowDown');
  key(el, 'Enter');
  assert.strictEqual(picked.kind, 'md');
  assert.strictEqual(picked.key, '/Users/u/launch/reddit-notes.md');
  assert.strictEqual(picked.source, 'disk');

  selector.destroy();
});

await test('a known path hides its disk copy; a bare known name hides nothing', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({
    entries: [{ kind: 'md', key: 'docs/reddit-post.md' }, { kind: 'md', key: 'reddit-faq.md' }],
    onPick: () => {},
    ...spy,
  });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'reddit');
  progress(selector, spy, {
    done: true, tier: 'cwd',
    files: F(
      '/Users/u/repo/docs/reddit-post.md',
      '/Users/u/repo/notes/reddit-faq.md',
      '/Users/u/repo/reddit-draft.md',
    ),
  });

  const keys = [...document.querySelectorAll('.at-vsel-row .at-vsel-key')].map((k) => k.textContent);
  assert.deepStrictEqual(keys, ['docs/reddit-post.md', 'reddit-faq.md', 'notes/reddit-faq.md', 'reddit-draft.md']);
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 2 matching reddit');

  selector.destroy();
});

await test('a review package on disk is a review row; a known review link hides it', () => {
  const pkg = '/Users/u/repo/.git/review/work-baseline/work-baseline.md';
  const spy = diskSpy();
  let picked = null;
  const selector = createViewerSelector({ entries: [], onPick: (e) => { picked = e; }, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'baseline');
  progress(selector, spy, { done: true, tier: 'cwd', files: F(pkg) });

  const row = document.querySelector('.at-vsel-row');
  assert.strictEqual(row.querySelector('.at-vsel-tag').textContent, 'review');
  assert.strictEqual(row.querySelector('.at-vsel-key').textContent, '.git/review/work-baseline/work-baseline.md');
  key(el, 'Enter');
  assert.strictEqual(picked.kind, 'review');
  assert.strictEqual(picked.key, `review://${pkg}`);
  assert.strictEqual(picked.source, 'disk');
  selector.destroy();

  const spy2 = diskSpy();
  const known = createViewerSelector({
    entries: [{ kind: 'review', key: `review://${pkg}` }], onPick: () => {}, ...spy2,
  });
  input(document.querySelector('.at-vsel-input'), 'baseline');
  progress(known, spy2, { done: true, tier: 'cwd', files: F(pkg) });
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 1);
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — none matching baseline');
  known.destroy();
});

await test('absolute and ~ known paths hide their disk copies; a relative path elsewhere does not', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({
    entries: [
      { kind: 'md', key: '~/launch/plan-notes.md' },
      { kind: 'md', key: '/Users/u/repo/docs/plan-guide.md' },
      { kind: 'md', key: 'md/plan-intent.md' },
    ],
    onPick: () => {},
    ...spy,
  });
  input(document.querySelector('.at-vsel-input'), 'plan');
  progress(selector, spy, {
    done: true, tier: 'siblings',
    files: F(
      '/Users/u/launch/plan-notes.md',
      '/Users/u/repo/docs/plan-guide.md',
      '/Users/u/threads/md/plan-intent.md',
    ),
  });
  const keys = [...document.querySelectorAll('.at-vsel-row .at-vsel-key')].map((k) => k.textContent);
  // The ~ key and the absolute key each name one file, so their disk rows
  // fold in; md/plan-intent.md resolves by search, so its copy stays listed.
  assert.deepStrictEqual(keys, [
    '~/launch/plan-notes.md', '/Users/u/repo/docs/plan-guide.md', 'md/plan-intent.md',
    '~/threads/md/plan-intent.md',
  ]);
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 1 matching plan');
  selector.destroy();
});

await test('a known path the filter drops hides nothing', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({
    entries: [{ kind: 'md', key: '/Users/u/launch/open.md' }],
    onPick: () => {},
    ...spy,
  });
  const el = document.querySelector('.at-vsel-input');
  // "~/launch" is in the disk label and not in the printed absolute key, so
  // the known row is off screen and its disk copy must show.
  input(el, '~/launch');
  progress(selector, spy, { done: true, tier: 'siblings', files: F('/Users/u/launch/open.md') });
  let keys = [...document.querySelectorAll('.at-vsel-row .at-vsel-key')].map((k) => k.textContent);
  assert.deepStrictEqual(keys, ['~/launch/open.md']);
  // Once the known row matches too, the file shows once, as the known row.
  input(el, 'launch/open');
  keys = [...document.querySelectorAll('.at-vsel-row .at-vsel-key')].map((k) => k.textContent);
  assert.deepStrictEqual(keys, ['/Users/u/launch/open.md']);
  selector.destroy();
});

await test('disk rows keep the walk\'s order and show their age', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: [], onPick: () => {}, ...spy });
  input(document.querySelector('.at-vsel-input'), 'reddit');
  const now = Math.floor(Date.now() / 1000);
  progress(selector, spy, {
    done: false, tier: 'cwd',
    files: [
      { path: '/Users/u/repo/notes/reddit-today.md', modified: now - 3 * 3600 },
      { path: '/Users/u/repo/docs/reddit-old.md', modified: now - 40 * 86400 },
    ],
  });
  progress(selector, spy, {
    done: true, tier: 'siblings',
    files: [{ path: '/Users/u/launch/reddit-fresh.md', modified: now - 120 }],
  });
  const rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.deepStrictEqual(
    rows.map((r) => r.querySelector('.at-vsel-key').textContent),
    ['notes/reddit-today.md', 'docs/reddit-old.md', '~/launch/reddit-fresh.md']
  );
  assert.deepStrictEqual(rows.map((r) => r.querySelector('.at-vsel-age').textContent), ['3h', '1mo', '2m']);
  selector.destroy();
});

await test('the disk list caps at twelve rows and asks for more letters', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: [], onPick: () => {}, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'note');
  const files = F(...Array.from({ length: 15 }, (_, i) => `/Users/u/repo/note-${String(i).padStart(2, '0')}.md`));
  progress(selector, spy, { done: true, tier: 'cwd', files });

  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 12);
  assert.strictEqual(document.querySelector('.at-vsel-more').textContent, '3 more · keep typing to narrow');
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 15 matching note');

  input(el, 'note-1');
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 5);
  assert.strictEqual(document.querySelector('.at-vsel-more'), null);

  selector.destroy();
});

await test('a finished walk with no match says so; a stale request id is ignored', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: ENTRIES, onPick: () => {}, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'zzz');

  selector.handleDiskSearchProgress({
    requestId: 'disk-stale', ...DISK_CTX, done: false, tier: 'cwd', files: F('/Users/u/repo/zzz.md'),
  });
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 0);

  progress(selector, spy, { done: true, tier: null, files: [] });
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — none matching zzz');
  assert.ok(document.querySelector('.at-vsel-divider').textContent.includes('No viewers match'));

  selector.destroy();
});

await test('a tier the budget cut short is called a partial walk', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: [], onPick: () => {}, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'reddit');
  progress(selector, spy, { done: false, tier: 'cwd', files: [], partial: false });
  progress(selector, spy, { done: false, tier: 'siblings', files: F('/Users/u/x/reddit.md'), partial: true });
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 1 matching reddit · searching…');
  progress(selector, spy, { done: true, tier: null, files: [] });
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 1 matching reddit · partial walk');
  assert.strictEqual(selector._state().disk.partial, true);

  selector.destroy();
});

await test('the disk section hides below three letters and returns without a new walk', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({ entries: [], onPick: () => {}, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'reddit');
  progress(selector, spy, { done: true, tier: 'cwd', files: F('/Users/u/repo/reddit.md') });
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 1);

  input(el, 're');
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider'), null);
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 0);

  input(el, 'red');
  assert.strictEqual(spy.calls.length, 1);
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 1);

  selector.destroy();
});

await test('Delete on a disk row forgets nothing', () => {
  const spy = diskSpy();
  let removed = null;
  const selector = createViewerSelector({ entries: [], onPick: () => {}, onRemove: (e) => { removed = e; }, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'reddit');
  progress(selector, spy, { done: true, tier: 'cwd', files: F('/Users/u/repo/reddit.md') });

  key(el, 'Delete');
  assert.strictEqual(removed, null);
  assert.strictEqual(document.querySelectorAll('.at-vsel-row').length, 1);

  selector.destroy();
});

await test('a disk row for what the band renders is a file row, tagged by kind, picked with its absolute path', () => {
  const spy = diskSpy();
  let picked = null;
  const selector = createViewerSelector({ entries: [], onPick: (e) => { picked = e; }, ...spy });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'hero');
  progress(selector, spy, {
    done: true, tier: 'siblings',
    files: F(
      '/Users/u/launch/hero.mp4', '/Users/u/launch/hero.png', '/Users/u/launch/hero.pdf',
      '/Users/u/launch/hero.md', '/Users/u/launch/hero.html', '/Users/u/launch/hero.flac',
    ),
  });
  const rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.deepStrictEqual(
    rows.map((r) => r.querySelector('.at-vsel-tag').textContent),
    ['video', 'image', 'pdf', 'md', 'html', 'audio']
  );
  key(el, 'Enter');
  assert.deepStrictEqual([picked.kind, picked.key, picked.source], ['file', '/Users/u/launch/hero.mp4', 'disk']);
  key(el, 'ArrowDown'); key(el, 'ArrowDown'); key(el, 'ArrowDown');
  key(el, 'Enter');
  assert.deepStrictEqual([picked.kind, picked.key], ['md', '/Users/u/launch/hero.md']);

  selector.destroy();
});

await test('a file:// row the terminal printed hides its disk copy', () => {
  const spy = diskSpy();
  const selector = createViewerSelector({
    entries: [{ kind: 'url', key: 'file:///Users/u/launch/hero%20shot.png' }],
    onPick: () => {},
    ...spy,
  });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'hero');
  progress(selector, spy, {
    done: true, tier: 'siblings',
    files: F('/Users/u/launch/hero shot.png', '/Users/u/launch/hero.mp4'),
  });
  const keys = [...document.querySelectorAll('.at-vsel-row .at-vsel-key')].map((k) => k.textContent);
  assert.deepStrictEqual(keys, ['file:///Users/u/launch/hero%20shot.png', '~/launch/hero.mp4']);
  assert.deepStrictEqual(
    [...document.querySelectorAll('.at-vsel-row .at-vsel-tag')].map((t) => t.textContent),
    ['image', 'video']
  );
  assert.strictEqual(document.querySelector('.at-vsel-disk-divider').textContent, 'On disk — 1 matching hero');

  selector.destroy();
});

await test('the open viewer hides its disk copy, is picked as open, and is not forgotten', () => {
  const spy = diskSpy();
  const doc = { kind: 'md', key: '/Users/u/repo/docs/open.md', viewed: true };
  let picked = null;
  let removed = null;
  const selector = createViewerSelector({
    entries: [doc], current: { ...doc, hidden: false, inSight: true },
    onPick: (e) => { picked = e; }, onRemove: (e) => { removed = e; },
    ...spy,
  });
  const el = document.querySelector('.at-vsel-input');
  input(el, 'open');
  progress(selector, spy, { done: true, tier: 'cwd', files: F('/Users/u/repo/docs/open.md', '/Users/u/repo/docs/open-2.md') });
  const rows = [...document.querySelectorAll('.at-vsel-row')];
  assert.deepStrictEqual(
    rows.map((r) => r.querySelector('.at-vsel-key').textContent),
    ['/Users/u/repo/docs/open.md', 'docs/open-2.md'],
  );
  assert.strictEqual(rows[0].querySelector('.at-vsel-state').textContent, 'open');
  assert.strictEqual(document.querySelector('.at-vsel-divider').textContent, 'Recent viewers — 1 matching open');
  key(el, 'Delete');
  assert.strictEqual(removed, null);
  key(el, 'Enter');
  assert.deepStrictEqual(picked, { kind: 'md', key: doc.key, open: true });
  selector.destroy();
});

await test('destroy cancels a walk still running and leaves a finished one alone', () => {
  const running = diskSpy();
  const selector = createViewerSelector({ entries: [], onPick: () => {}, ...running });
  input(document.querySelector('.at-vsel-input'), 'reddit');
  selector.destroy();
  assert.deepStrictEqual(running.cancels, [running.calls[0].requestId]);

  const finished = diskSpy();
  const other = createViewerSelector({ entries: [], onPick: () => {}, ...finished });
  input(document.querySelector('.at-vsel-input'), 'reddit');
  progress(other, finished, { done: true, tier: null, files: [] });
  other.destroy();
  assert.deepStrictEqual(finished.cancels, []);
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
if (testsFailed > 0) process.exit(1);

})();
