// Guards the jump-to-line "landing pulse": when the viewer lands on a requested
// line it flashes the resolved block in the live change-diff colour vocabulary
// (green = added, blue = deletion point, neutral otherwise), and a plain open
// with no target must NOT flash. The pulse reuses the md-change-pulse keyframes
// and the --exact/--anchor colours, so this test locks the coupling that would
// otherwise break silently under a rename or a landAt refactor.
//
// Mounts the REAL src/markdown-viewer.js in jsdom (mirrors integration.test.js).

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
dom.window.matchMedia = dom.window.matchMedia || (() => ({
  matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
}));
if (!dom.window.CSS) dom.window.CSS = { escape: (s) => s };

const { createMarkdownViewer } = require('../src/markdown-viewer');

// Predictable 1-based source lines:
//  1 '# Heading' | 3 'Alpha ...' | 5 'Bravo ...' | 7 'Charlie ...'
const FIXTURE = [
  '# Heading',
  '',
  'Alpha paragraph, the added one.',
  '',
  'Bravo paragraph, near a deletion.',
  '',
  'Charlie context paragraph.',
  '',
  '## Delta section, styled',
  '',
  'Delta paragraph with **bold emphasis** and a `code span` in it.',
  '',
  '- tight bullet one',
  '- tight bullet two',
  '',
  'A different paragraph quotes Cut-off source text in the middle.',
  '',
  'Cut-off source text continues with **Markdown syntax**.',
  '',
  'Literal dots can precede more text.',
  '',
  'Literal dots...',
  '',
  // 24 header | 25 rule | 26..28 rows
  '| Service | Owner | Status |',
  '| --- | --- | --- |',
  '| svc-1 | team-a | Ready |',
  '| svc-2 | team-b | Planned |',
  '| svc-3 | team-c | Hold |',
].join('\n');

const noop = () => {};
const toasts = [];
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: FIXTURE }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 1, size: FIXTURE.length }),
  // A sidecar thread store exists for any doc the user comments on, and open()
  // polls it right after landAt — the resulting layoutSpread rebuilds the
  // article's innerHTML on landing's heels. Supplying one makes every landing
  // below run against that rebuild, so the flash checks also lock the pulse's
  // survival of it (it used to die at birth, leaving no arrival indication).
  readMarkdownThreads: async () => ({ success: true, data: { threads: [], turn: 0 } }),
  submitInlineComment: noop,
  showToast: (message, opts) => toasts.push({ message, variant: (opts && opts.variant) || 'info' }),
  openURL: noop,
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  openSearchBar: noop,
  closeSearchBar: noop,
  getSearchState: () => ({ isOpen: false }),
  onClose: noop,
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function landing(opts) {
  toasts.length = 0;
  await viewer.open({ filePath: '/fake/doc.md', ...opts });
  await sleep(20); // let the open() rAF run landAt, plus the layout rAF
  const targets = Array.from(document.querySelectorAll('.md-landing-target'));
  const pulsed = Array.from(document.querySelectorAll('.md-landing-pulse'));
  const first = pulsed[0] || null;
  return {
    landedText: (targets[0] ? targets[0].textContent : '').trim(),
    targetCount: targets.length,
    pulseCount: pulsed.length,
    variant: first ? Array.from(first.classList).find((c) => /^md-landing-pulse--/.test(c)) : null,
    toasts: toasts.slice(),
  };
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  // Deleted line: renderer resolves it forward and asks for an 'anchor' landing.
  const del = await landing({ line: 5, matchText: 'Bravo paragraph, near a deletion.', landingKind: 'anchor' });
  check('deleted-line jump lands on the resolved block', del.landedText.includes('Bravo'), del);
  check('deleted-line flashes blue (anchor)', del.variant === 'md-landing-pulse--anchor', del);

  // Added line: 'exact'.
  const add = await landing({ line: 3, matchText: 'Alpha paragraph, the added one.', landingKind: 'exact' });
  check('added-line jump lands on the resolved block', add.landedText.includes('Alpha'), add);
  check('added-line flashes green (exact)', add.variant === 'md-landing-pulse--exact', add);

  // Context line: neutral.
  const ctx = await landing({ line: 7, matchText: 'Charlie context paragraph.', landingKind: 'neutral' });
  check('context-line flashes neutral', ctx.variant === 'md-landing-pulse--neutral', ctx);

  // A jump with no kind (e.g. a source-line / IDE nav) still flashes, defaulting neutral.
  const dflt = await landing({ line: 3, matchText: 'Alpha paragraph, the added one.' });
  check('kindless jump defaults to a neutral flash', dflt.variant === 'md-landing-pulse--neutral', dflt);

  // Plain open (no line, no text): nothing was requested, so nothing is marked
  // or flashed (the first block would otherwise wear the landing tint).
  const plain = await landing({});
  check('plain open marks and flashes nothing', plain.pulseCount === 0 && plain.targetCount === 0, plain);

  // matchText quoted from a terminal diff row is RAW markdown source. The
  // rendered text sheds the syntax (## on headings, ** around bold, backticks),
  // so these land via the source-text lookup, not the rendered-text scan.
  const rawHeading = await landing({ matchText: '## Delta section, styled' });
  check('raw-markdown heading matchText lands on the heading', rawHeading.landedText.includes('Delta section'), rawHeading);
  check('raw-markdown heading matchText flashes', rawHeading.pulseCount >= 1, rawHeading);

  const rawInline = await landing({ matchText: 'Delta paragraph with **bold emphasis** and a `code span` in it.' });
  check('raw-markdown inline-styled matchText lands on its paragraph', rawInline.landedText.includes('bold emphasis'), rawInline);

  const clipped = await landing({ matchText: 'Cut-off source text ...' });
  check('a clipped excerpt matches the start of the source row', clipped.landedText.startsWith('Cut-off source text continues'), clipped);
  check('a clipped source match raises no toast', clipped.toasts.length === 0, clipped);

  const unicodeClip = await landing({ matchText: 'Delta paragraph with **bold empha…' });
  check('a Unicode ellipsis can truncate raw Markdown mid-word', unicodeClip.landedText.includes('bold emphasis'), unicodeClip);

  const literalDots = await landing({ matchText: 'Literal dots...' });
  check('literal trailing dots take precedence over a prefix match', literalDots.landedText === 'Literal dots...', literalDots);

  // Rendered-prose quotes still land through the rendered-text scan.
  const rendered = await landing({ matchText: 'Bravo paragraph, near a deletion.' });
  check('plain prose matchText still lands', rendered.landedText.includes('Bravo'), rendered);

  // A diff row inside a tight list: markdown-it hides the item's paragraph and
  // the <li> carries the text. The jump must land on the <li>, silently; it
  // used to resolve to the hidden paragraph, find no element, and raise the
  // sticky "Line N not found" error over the viewer.
  const tightLine = await landing({ line: 14, matchText: '- tight bullet two', landingKind: 'exact' });
  check('tight-list line jump lands on the list item', tightLine.landedText === 'tight bullet two', tightLine);
  check('tight-list line jump raises no toast', tightLine.toasts.length === 0, tightLine);
  check('tight-list line jump flashes', tightLine.pulseCount >= 1, tightLine);

  // The same row quoted without a line number lands through the source-text path.
  const tightText = await landing({ matchText: '- tight bullet two' });
  check('tight-list raw-markdown matchText lands on the list item', tightText.landedText === 'tight bullet two', tightText);
  check('tight-list raw-markdown matchText raises no toast', tightText.toasts.length === 0, tightText);

  // A table is one block, and a line of it is a row: the landing is the row,
  // its cells in both copies, and never the whole table.
  const landedAs = () => Array.from(document.querySelectorAll('.md-landing-target')).map((el) => el.tagName).join('');
  const row = await landing({ line: 27, landingKind: 'exact' });
  check('a line in a table lands on its row', row.landedText === 'svc-2' && row.targetCount === 6 && landedAs() === 'TDTDTDTDTDTD',
    { ...row, as: landedAs() });
  check('the row flashes, in the jump\'s colour', row.pulseCount === 6 && row.variant === 'md-landing-pulse--exact', row);
  check('a line in a table raises no toast', row.toasts.length === 0, row);
  const header = await landing({ line: 25 });
  check('the header\'s line and its rule land on the header row', header.landedText === 'Service' && landedAs() === 'THTHTHTHTHTH',
    { ...header, as: landedAs() });
  const rowText = await landing({ matchText: '| svc-3 | team-c | Hold |' });
  check('a quoted source row lands on that row', rowText.landedText === 'svc-3' && rowText.targetCount === 6, rowText);
  const cellText = await landing({ matchText: 'team-c' });
  check('text quoted from a cell lands on the cell\'s row', cellText.landedText === 'svc-3' && cellText.targetCount === 6, cellText);
  const clippedRow = await landing({ matchText: '| svc-1 | team-a ...' });
  check('a clipped source row lands on that row', clippedRow.landedText === 'svc-1' && clippedRow.targetCount === 6, clippedRow);

  // A matchText that exists nowhere: no flash, viewer falls back to the top.
  const miss = await landing({ matchText: 'text that is in no version of this doc' });
  check('missing matchText marks and flashes nothing', miss.pulseCount === 0 && miss.targetCount === 0, miss);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => { console.error(err); process.exit(1); });
