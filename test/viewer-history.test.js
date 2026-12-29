const assert = require('assert');
const {
  ViewerHistory,
  ViewerStreamAccumulator,
  ViewerValidationMemory,
  analyzeRendererWrappedTarget,
  collectBufferViewerCandidates,
  collectBufferViewerMatchRows,
  extractViewerCandidateMatches,
  extractViewerCandidates,
  rendererWrappedRunStart,
  rendererWrappedTargetsAt,
  sameViewer,
  stripTerminalSequences,
  viewerFileUrlToPath,
} = require('../src/viewer-history');

let passed = 0;
let failed = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function keys(entries) {
  return entries.map((entry) => `${entry.kind}:${entry.key}`);
}

function fakeBuffer(lines) {
  return {
    length: lines.length,
    getLine(index) {
      const line = lines[index];
      return line && {
        isWrapped: !!line.wrapped,
        translateToString: () => line.text,
      };
    },
  };
}

async function run() {
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`✓ ${name}`);
      passed++;
    } catch (error) {
      console.log(`✗ ${name}`);
      console.log(`  ${error.stack || error.message}`);
      failed++;
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

test('extracts every URL and bare markdown path in text order', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('See README.md, https://one.example/page and docs/guide.markdown.')),
    ['md:README.md', 'url:https://one.example/page', 'md:docs/guide.markdown']
  );
});

test('does not duplicate markdown paths inside URL candidates', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:///tmp/report.md file:///tmp/notes.md')),
    ['review:review:///tmp/report.md', 'url:file:///tmp/notes.md']
  );
});

test('a review link printed with a space before its path is one canonical candidate', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:// /home/me/.git/review/work/work.md')),
    ['review:review:///home/me/.git/review/work/work.md']
  );
});

test('reconstructs a review package hard-wrapped by a terminal renderer', () => {
  const expected = 'review:///home/me/.git/review/work-long-name/work-long-name.md';
  const rendered = 'review:///home/me/.git/review/work-long-name/work-long-na    \r\n  me.md.\r\n';
  assert.deepStrictEqual(keys(extractViewerCandidates(rendered)), [`review:${expected}`]);
});

test('reconstructs a hard-wrapped explicit markdown path', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('/home/me/docs/architecture-not  \n  es.md\n')),
    ['md:/home/me/docs/architecture-notes.md']
  );
});

test('a continuation gutter is sufficient without trailing row padding', () => {
  const rendered = 'review:///tmp/work-na\n  me.md\n';
  assert.deepStrictEqual(
    keys(extractViewerCandidates(rendered)),
    ['review:review:///tmp/work-name.md']
  );
  assert.strictEqual(extractViewerCandidateMatches(rendered)[0].rendererWrapped, true);
});

test('does not join a hard newline without a continuation gutter', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:///tmp/work-na\nme.md\n')),
    ['review:review:///tmp/work-na', 'md:me.md']
  );
});

test('reconstructs a padded review link following a short label', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('Open review:///tmp/work-na  \n  me.md\n')),
    ['review:review:///tmp/work-name.md']
  );
});

test('reconstructs a review when the md suffix straddles the hard wrap', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:///tmp/work-name.m  \n  d\n')),
    ['review:review:///tmp/work-name.md']
  );
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:///tmp/work-name.  \n  md\n')),
    ['review:review:///tmp/work-name.md']
  );
});

test('reconstructs a markdown path a word-wrapping CLI broke mid-sentence', () => {
  // Codex: the path follows prose on its row, splits at a hyphen, and the
  // continuation runs on into the rest of the sentence.
  const rendered = [
    '  I retook all three frames: comparison (/Users/me/launch/hero-docs-september-',
    '  30/README.md) · notes (/Users/me/launch/notes.md).',
  ].join('\n');
  assert.deepStrictEqual(keys(extractViewerCandidates(rendered)), [
    'md:/Users/me/launch/hero-docs-september-30/README.md',
    'md:/Users/me/launch/notes.md',
  ]);
  assert.strictEqual(extractViewerCandidateMatches(rendered)[0].rendererWrapped, true);
});

test('reconstructs a review link whose continuation runs on into prose', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('Package at review:///tmp/work-na\n  me.md, ready for you.\n')),
    ['review:review:///tmp/work-name.md']
  );
});

test('a review link ending its row stays whole when the next row is prose', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('Package at review:///tmp/work.md\n  is ready.\n')),
    ['review:review:///tmp/work.md']
  );
});

test('a continuation must end the markdown token', () => {
  assert.deepStrictEqual(
    extractViewerCandidateMatches('saved (/tmp/run-\n  notes.md.bak) earlier\n')
      .filter((match) => match.rendererWrapped),
    []
  );
});

test('recognizes Cursor vertical gutters as renderer wrap geometry', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('│ review:///tmp/work-na │\n│ me.md │\n')),
    ['review:review:///tmp/work-name.md']
  );
});

test('does not guess across a hard newline in a web URL', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('https://example.test/long-pa\n  th\n')),
    ['url:https://example.test/long-pa']
  );
});

test('does not join an already-complete review with the next indented document', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:///tmp/complete.md\n  notes.md\n')),
    ['review:review:///tmp/complete.md', 'md:notes.md']
  );
});

test('the same package printed both ways is one entry', () => {
  const stream = new ViewerStreamAccumulator();
  assert.deepStrictEqual(
    keys(stream.push('review:// /tmp/pkg.md\r\nreview:///tmp/pkg.md\r\n')),
    ['review:review:///tmp/pkg.md']
  );
  assert.deepStrictEqual(keys(stream.entries()), ['review:review:///tmp/pkg.md']);
});

test('prose about the scheme is not a package', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('Click the review:// link the agent printed.')),
    []
  );
});

test('file URL paths map local and WSL-hosted documents to POSIX paths', () => {
  assert.strictEqual(viewerFileUrlToPath('file:///tmp/report.html'), '/tmp/report.html');
  assert.strictEqual(
    viewerFileUrlToPath('file://wsl.localhost/Ubuntu/home/me/report.html'),
    '/home/me/report.html'
  );
  assert.strictEqual(viewerFileUrlToPath('file:///C:/work/my%20report.html?v=2'), '/mnt/c/work/my report.html');
});

test('extracts line-anchored and WSL UNC markdown paths', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('README.mdown:42 \\\\wsl.localhost\\Ubuntu\\home\\me\\plan.md')),
    ['md:README.mdown', 'md:/home/me/plan.md']
  );
});

test('a diff header names its file once, without the a/ and b/ sides', () => {
  const diff = [
    '  └ diff --git a/reddit/essay.md b/reddit/essay.md',
    '    index aad8084..a4c4c59 100644',
    '    --- a/reddit/essay.md',
    '    +++ b/reddit/essay.md',
    'Edited reddit/essay.md and a/notes.md',
  ].join('\n');
  assert.deepStrictEqual(keys(extractViewerCandidates(diff)), ['md:reddit/essay.md', 'md:a/notes.md']);
});

test('strips OSC and CSI controls while preserving rendered text', () => {
  const styled = '\x1b]7;file://host/tmp\x07\x1b[34mUpdate(\x1b[1mplan.md\x1b[0m)';
  assert.strictEqual(stripTerminalSequences(styled), 'Update(plan.md)');
});

test('stream accumulator joins candidates split across chunks', () => {
  const stream = new ViewerStreamAccumulator();
  assert.deepStrictEqual(stream.push('open https://exa'), []);
  assert.deepStrictEqual(keys(stream.push('mple.test/report\r\n')), ['url:https://example.test/report']);
  assert.deepStrictEqual(keys(stream.entries()), ['url:https://example.test/report']);
});

test('stream accumulator waits for a hard-wrapped review continuation', () => {
  const stream = new ViewerStreamAccumulator();
  const head = 'review:///home/me/.git/review/work-long-name/work-long-na';
  assert.deepStrictEqual(stream.push(`${head}\r\n`), []);
  for (const character of '  me.md') assert.deepStrictEqual(stream.push(character), []);
  assert.deepStrictEqual(keys(stream.push('\r\n')), [
    'review:review:///home/me/.git/review/work-long-name/work-long-name.md',
  ]);
  assert.deepStrictEqual(
    keys(stream.entries()),
    ['review:review:///home/me/.git/review/work-long-name/work-long-name.md']
  );
});

test('stream accumulator commits a boundary candidate when its delimiter arrives', () => {
  const stream = new ViewerStreamAccumulator();
  assert.deepStrictEqual(stream.push('https://whole.example/path'), []);
  assert.deepStrictEqual(keys(stream.push('\r\n')), ['url:https://whole.example/path']);
  assert.deepStrictEqual(keys(stream.entries()), ['url:https://whole.example/path']);
});

test('per-keystroke echo records no truncated ghost candidates', () => {
  const stream = new ViewerStreamAccumulator();
  // Interactive typing: every character is its own PTY chunk. The dots after
  // "code" and "example" used to commit "https://code" and
  // "https://code.example" as ghosts (the regex trims trailing punctuation,
  // so those matches looked delimiter-terminated).
  for (const ch of 'echo https://code.example.com/c/agent-term/+/42') {
    assert.deepStrictEqual(stream.push(ch), []);
  }
  assert.deepStrictEqual(
    keys(stream.push('\r\n')),
    ['url:https://code.example.com/c/agent-term/+/42']
  );
  assert.deepStrictEqual(keys(stream.entries()), ['url:https://code.example.com/c/agent-term/+/42']);
});

test('sentence-final punctuation inside one chunk still commits immediately', () => {
  const stream = new ViewerStreamAccumulator();
  assert.deepStrictEqual(
    keys(stream.push('see https://a.example/doc.\r\n')),
    ['url:https://a.example/doc']
  );
});

test('a candidate deferred behind trailing punctuation commits on its delimiter', () => {
  const stream = new ViewerStreamAccumulator();
  assert.deepStrictEqual(stream.push('see https://a.example/doc.'), []);
  assert.deepStrictEqual(keys(stream.push('\r\n')), ['url:https://a.example/doc']);
});

test('a markdown path typed per-keystroke commits once, whole', () => {
  const stream = new ViewerStreamAccumulator();
  for (const ch of 'cat docs/august.plan.md') {
    assert.deepStrictEqual(stream.push(ch), []);
  }
  assert.deepStrictEqual(keys(stream.push('\r\n')), ['md:docs/august.plan.md']);
});

test('stream accumulator joins a URL across a chunk-split ANSI sequence', () => {
  const stream = new ViewerStreamAccumulator();
  assert.deepStrictEqual(stream.push('open https://exa\x1b[3'), []);
  stream.push('1mmple.test/report\x1b[0m\r\n');
  assert.deepStrictEqual(keys(stream.entries()), ['url:https://example.test/report']);
});

test('stream accumulator extracts ANSI-styled bare markdown paths', () => {
  const stream = new ViewerStreamAccumulator();
  stream.push('\x1b[36mEdit(\x1b[1mdocs/plan.md\x1b[0m)\r\n');
  assert.deepStrictEqual(keys(stream.entries()), ['md:docs/plan.md']);
});

test('stream accumulator retains OSC 8 URL targets from alt-screen output', () => {
  const stream = new ViewerStreamAccumulator();
  stream.push('\x1b]8;;https://hidden.example/review\x07open review\x1b]8;;\x07');
  assert.deepStrictEqual(keys(stream.entries()), ['url:https://hidden.example/review']);
});

test('alt-screen repaint controls terminate the preceding candidate', () => {
  const stream = new ViewerStreamAccumulator();
  stream.push('https://before-repaint.example/page\x1b[2Jreplacement frame');
  assert.deepStrictEqual(keys(stream.entries()), ['url:https://before-repaint.example/page']);
});

test('stream accumulator retains all same-kind entries newest first', () => {
  const stream = new ViewerStreamAccumulator();
  stream.push('https://one.example/a\r\n');
  stream.push('https://two.example/b\r\n');
  stream.push('https://three.example/c\r\n');
  assert.deepStrictEqual(keys(stream.entries()), [
    'url:https://three.example/c',
    'url:https://two.example/b',
    'url:https://one.example/a',
  ]);
});

test('buffer collector rebuilds soft wraps and returns newest/rightmost first', () => {
  const buffer = fakeBuffer([
    { text: 'old https://old.example/page' },
    { text: 'new docs/plan.md https://new.exam' },
    { text: 'ple/page', wrapped: true },
  ]);
  assert.deepStrictEqual(keys(collectBufferViewerCandidates(buffer)), [
    'url:https://new.example/page',
    'md:docs/plan.md',
    'url:https://old.example/page',
  ]);
});

test('buffer collector reconstructs hard-wrapped local document targets', () => {
  const buffer = fakeBuffer([
    { text: 'review:///home/me/.git/review/work-long-name/work-long-na' },
    { text: '  me.md' },
    { text: '/home/me/docs/architecture-not' },
    { text: '  es.md' },
  ]);
  assert.deepStrictEqual(keys(collectBufferViewerCandidates(buffer)), [
    'md:/home/me/docs/architecture-notes.md',
    'review:review:///home/me/.git/review/work-long-name/work-long-name.md',
  ]);
  assert.deepStrictEqual(
    collectBufferViewerCandidates(buffer).map((entry) => entry.rendererWrapped),
    [true, true]
  );
});

test('renderer-wrapped analysis maps a resize-soft-wrapped head to physical rows', () => {
  const buffer = fakeBuffer([
    { text: 'review:///home/me/.git/review/work-long-' },
    { text: 'name/work-long-na  ', wrapped: true },
    { text: '  me.md    ' },
  ]);

  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert(analysis);
  assert.strictEqual(
    analysis.entry.key,
    'review:///home/me/.git/review/work-long-name/work-long-name.md'
  );
  assert.strictEqual(analysis.tailRow, 2);
  assert.deepStrictEqual(analysis.segments.map((segment) => segment.row), [0, 1, 2]);
  assert.strictEqual(
    analysis.segments.map((segment) => segment.text).join(''),
    analysis.entry.key
  );
});

test('renderer-wrapped analysis joins a path to any viewable file', () => {
  const buffer = fakeBuffer([
    { text: '• New screenshot (/Users/me/launch/hero-phone-september-30/phone-' },
    { text: '  2.png)' },
    { text: '  /Users/me/launch/clips/demo-recor' },
    { text: '  ding.mp4 and /Users/me/launch/report-fin' },
    { text: '  al.pdf' },
  ]);
  const joined = [0, 2, 3].map((row) => analyzeRendererWrappedTarget(buffer, row)?.entry);
  assert.deepStrictEqual(joined, [
    { kind: 'file', key: '/Users/me/launch/hero-phone-september-30/phone-2.png', rendererWrapped: true },
    { kind: 'file', key: '/Users/me/launch/clips/demo-recording.mp4', rendererWrapped: true },
    { kind: 'file', key: '/Users/me/launch/report-final.pdf', rendererWrapped: true },
  ]);
  // The selector still lists md docs and URLs only.
  assert.deepStrictEqual(collectBufferViewerCandidates(buffer), []);
});

test('a complete viewable path ending its row does not swallow the next row', () => {
  const buffer = fakeBuffer([
    { text: '  /Users/me/launch/phone-1.png' },
    { text: '  phone-2.png' },
  ]);
  assert.strictEqual(analyzeRendererWrappedTarget(buffer, 0), null);
});

test('renderer-wrapped analysis claims only the fragments on prose rows', () => {
  const head = 'See (/Users/me/launch/hero-docs-september-';
  const tail = '  30/README.md) and docs/plan.md.';
  const buffer = fakeBuffer([{ text: head }, { text: tail }]);

  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert(analysis);
  assert.strictEqual(analysis.entry.key, '/Users/me/launch/hero-docs-september-30/README.md');
  assert.deepStrictEqual(analysis.lines.map((line) => line.startRow), [0, 1]);
  assert.deepStrictEqual(analysis.spans, [
    { row: 0, start: head.indexOf('/Users'), end: head.length },
    { row: 1, start: 2, end: tail.indexOf(')') },
  ]);
  assert.deepStrictEqual(
    analysis.segments.map(({ row, start, end }) => ({ row, start, end })),
    analysis.spans
  );
});

test('a wrapped path keeps the line it is printed with apart from its key', () => {
  // Codex breaks the path at a hyphen; the line reference rides on the tail.
  const head = '• I moved the link into the closing paragraph (/Users/me/team-';
  const tail = '  notes/essays/files-in-terminal.md:67), made it explicit, and removed the landing-';
  const buffer = fakeBuffer([{ text: head }, { text: tail }, { text: '  page entry.' }]);

  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert(analysis);
  assert.deepStrictEqual(analysis.entry, {
    kind: 'md',
    key: '/Users/me/team-notes/essays/files-in-terminal.md',
    rendererWrapped: true,
  });
  assert.strictEqual(analysis.line, 67);
  assert.deepStrictEqual(
    analysis.segments.map(({ row, text }) => `${row}:${text}`),
    ['0:/Users/me/team-', '1:notes/essays/files-in-terminal.md:67']
  );
  assert.deepStrictEqual(collectBufferViewerCandidates(buffer), [analysis.entry]);
});

test('a wrapped path may break inside its extension', () => {
  const read = (...rows) => {
    const analysis = analyzeRendererWrappedTarget(fakeBuffer(rows.map((text) => ({ text }))), 0);
    return analysis && [analysis.entry.key, analysis.line];
  };
  // As Claude Code broke them in a view beside a document, 42 columns wide.
  assert.deepStrictEqual(read('  /repo/test/e2e/capture-select-comment.m', '  js:115 and more'), ['/repo/test/e2e/capture-select-comment.mjs', 115]);
  assert.deepStrictEqual(read('  /repo/test/', '  e2e/freeze-keeps-comments.mj', '  s:124'), ['/repo/test/e2e/freeze-keeps-comments.mjs', 124]);
  assert.deepStrictEqual(read('  See ~/work/page.ht', '  ml, which has it.'), ['~/work/page.html', null]);
  assert.deepStrictEqual(read('  ./src/renderer.', '  js:12'), ['./src/renderer.js', 12]);
  // Not a word that follows a whole name, or a sentence.
  assert.strictEqual(read('  See ./src/main.js', '  on the left'), null);
  assert.strictEqual(read('  It is in ./src/lib.', '  go there'), null);
});

test('a wrapped line reference may be a range or carry a column', () => {
  for (const [suffix, line] of [[':67-80', 67], [':12:5', 12], [':~9', 9]]) {
    const [match] = extractViewerCandidateMatches(`See (/tmp/run-\n  notes.md${suffix}) here.`);
    assert.strictEqual(match.entry.key, '/tmp/run-notes.md', suffix);
    assert.strictEqual(match.line, line, suffix);
    assert.strictEqual(match.segments[1].text, `notes.md${suffix}`, suffix);
  }
  assert.strictEqual(
    analyzeRendererWrappedTarget(fakeBuffer([{ text: 'See (/tmp/run-' }, { text: '  notes.md) here.' }]), 0).line,
    null
  );
});

// Claude Code's echo of a sent prompt: the text word-wraps at a 2-column
// indent, so a long path breaks at its slashes and hyphens over three rows.
const SENT_PROMPT_ROWS = [
  '› My edits on markdown document:',
  '  /Users/me/Documents/GitHub/',
  '  agentterm-launch/reddit/claudecode-tip-',
  '  combined-view.md',
  '',
  '  Read the notes in /Users/me/',
  '  Documents/GitHub/agentterm-launch/',
  '  reddit/notes-on-the-tip.md, then /Users/',
  '  me/Documents/GitHub/agent-threads/md/',
  '  user-intent.md.',
];

test('renderer-wrapped analysis joins a path across whole-fragment middle rows', () => {
  const buffer = fakeBuffer(SENT_PROMPT_ROWS.map((text) => ({ text })));
  const analysis = analyzeRendererWrappedTarget(buffer, 1);
  assert(analysis);
  assert.strictEqual(analysis.entry.key, '/Users/me/Documents/GitHub/agentterm-launch/reddit/claudecode-tip-combined-view.md');
  assert.deepStrictEqual([analysis.headRow, analysis.tailRow, analysis.endRow], [1, 3, 3]);
  assert.deepStrictEqual(analysis.lines.map((line) => line.startRow), [1, 2, 3]);
  assert.deepStrictEqual(
    analysis.segments.map(({ row, start, text }) => `${row}@${start}:${text}`),
    ['1@2:/Users/me/Documents/GitHub/', '2@2:agentterm-launch/reddit/claudecode-tip-', '3@2:combined-view.md']
  );
  assert.deepStrictEqual(analysis.spans.map(({ row }) => row), [1, 2, 3]);

  // A head after prose, with its tail running on into prose.
  assert.strictEqual(
    analyzeRendererWrappedTarget(buffer, 5).entry.key,
    '/Users/me/Documents/GitHub/agentterm-launch/reddit/notes-on-the-tip.md'
  );
  assert.strictEqual(
    analyzeRendererWrappedTarget(buffer, 7).entry.key,
    '/Users/me/Documents/GitHub/agent-threads/md/user-intent.md'
  );
  assert.deepStrictEqual(keys(collectBufferViewerCandidates(buffer)), [
    'md:/Users/me/Documents/GitHub/agent-threads/md/user-intent.md',
    'md:/Users/me/Documents/GitHub/agentterm-launch/reddit/notes-on-the-tip.md',
    'md:/Users/me/Documents/GitHub/agentterm-launch/reddit/claudecode-tip-combined-view.md',
  ]);
});

test('a middle or tail row finds the target it belongs to, from its head', () => {
  const buffer = fakeBuffer(SENT_PROMPT_ROWS.map((text) => ({ text })));
  for (const row of [1, 2, 3]) {
    assert.strictEqual(rendererWrappedRunStart(buffer, row), 1, `row ${row}`);
    assert.deepStrictEqual(rendererWrappedTargetsAt(buffer, row).map((a) => a.headRow), [1], `row ${row}`);
  }
  // A tail that a later head shares: both targets have a fragment on it.
  assert.strictEqual(rendererWrappedRunStart(buffer, 9), 5);
  assert.deepStrictEqual(rendererWrappedTargetsAt(buffer, 6).map((a) => a.headRow), [5]);
  assert.deepStrictEqual(rendererWrappedTargetsAt(buffer, 7).map((a) => a.headRow), [5, 7]);
  assert.deepStrictEqual(rendererWrappedTargetsAt(buffer, 9).map((a) => a.headRow), [7]);
  assert.deepStrictEqual(rendererWrappedTargetsAt(buffer, 4), []);
  assert.strictEqual(rendererWrappedRunStart(buffer, 4), 4);
});

test('renderer-wrapped analysis joins a path to any file the terminal knows', () => {
  // The screenshot's second path: four rows, ending in prose.
  const buffer = fakeBuffer([
    { text: '  Read the sent threads in /Users/me/' },
    { text: '  Documents/GitHub/agentterm-launch/' },
    { text: '  reddit/.agent-threads/claudecode-' },
    { text: '  tip-combined-view-comments.json and' },
    { text: '  attach /Users/me/Documents/quarterly-' },
    { text: '  report.docx too.' },
  ]);
  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert.deepStrictEqual(analysis.entry, {
    kind: 'file',
    key: '/Users/me/Documents/GitHub/agentterm-launch/reddit/.agent-threads/claudecode-tip-combined-view-comments.json',
    rendererWrapped: true,
  });
  assert.strictEqual(analysis.tailRow, 3);
  assert.strictEqual(analyzeRendererWrappedTarget(buffer, 4).entry.key, '/Users/me/Documents/quarterly-report.docx');
  // The selector still lists md docs and URLs only.
  assert.deepStrictEqual(collectBufferViewerCandidates(buffer), []);
});

test("joins the path of Codex's change line, which it wraps at the left edge", () => {
  const buffer = fakeBuffer([
    { text: '• Edited ~/Documents/GitHub/agentterm-launch/reddit/codex-tip-   ' },
    { text: 'combined-view.md (+1 -1)' },
    { text: '    5 -Why I weave doc editing into my Codex chats' },
  ]);
  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert.deepStrictEqual(analysis.entry, {
    kind: 'md',
    key: '~/Documents/GitHub/agentterm-launch/reddit/codex-tip-combined-view.md',
    rendererWrapped: true,
  });
  assert.deepStrictEqual(
    analysis.segments.map(({ row, start, text }) => `${row}:${start}:${text}`),
    ['0:9:~/Documents/GitHub/agentterm-launch/reddit/codex-tip-', '1:0:combined-view.md']
  );
  assert.deepStrictEqual(rendererWrappedTargetsAt(buffer, 1).map((a) => a.headRow), [0]);
  assert.deepStrictEqual(collectBufferViewerCandidates(buffer), [analysis.entry]);
});

test('a change line names its file without a folder in front or an extension', () => {
  const joined = (...rows) => {
    const analysis = analyzeRendererWrappedTarget(fakeBuffer(rows.map((text) => ({ text }))), 0);
    return analysis && `${analysis.entry.kind}:${analysis.entry.key}`;
  };
  assert.strictEqual(joined('• Edited docs/dev/md-', 'design.md (+3 -1)'), 'md:docs/dev/md-design.md');
  assert.strictEqual(joined('  └ src/chrome-', '  panel.js (+3 -1)'), 'file:src/chrome-panel.js');
  assert.strictEqual(joined('• Added docker/build-', 'image/Dockerfile (+9 -0)'), 'file:docker/build-image/Dockerfile');
  assert.strictEqual(joined('• Deleted docs/', 'dev/very-', 'long-name.md (+0 -9)'), 'md:docs/dev/very-long-name.md');
  // The counts can wrap too, or be a row of their own.
  assert.strictEqual(joined('• Edited docs/dev/md-', 'design.md (+3', '-1)'), 'md:docs/dev/md-design.md');
  assert.strictEqual(joined('• Edited docs/dev/md-', 'design.md', '(+3 -1)'), 'md:docs/dev/md-design.md');
  // A renamed file is the one it is now.
  assert.strictEqual(joined('• Edited docs/old.md → docs/new-', 'name.md (+1 -1)'), 'md:docs/new-name.md');
});

test('rows at the left edge join under a change line only', () => {
  for (const rows of [
    ['See ~/Documents/launch/codex-tip-', 'combined-view.md (+1 -1)'],
    ['• See ~/Documents/launch/codex-tip-', 'combined-view.md for it'],
    ['• Edited docs/notes.md', '(+1 -1)'],
    ['• Edited 2 files (+4 -2)', '  └ docs/notes.md (+1 -1)'],
  ]) {
    assert.strictEqual(analyzeRendererWrappedTarget(fakeBuffer(rows.map((text) => ({ text }))), 0), null, rows[0]);
  }
});

test('a middle row ending in a complete name ends the path there', () => {
  const buffer = fakeBuffer([
    { text: '  /Users/me/launch/' },
    { text: '  notes.md' },
    { text: '  plan.md' },
  ]);
  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert.strictEqual(analysis.entry.key, '/Users/me/launch/notes.md');
  assert.strictEqual(analysis.tailRow, 1);
});

test('a resize-soft-wrapped middle row maps to its physical rows', () => {
  const buffer = fakeBuffer([
    { text: '  /Users/me/launch/' },
    { text: '  a-long-folder-' },
    { text: 'name/more-', wrapped: true },
    { text: '  notes.md' },
  ]);
  const analysis = analyzeRendererWrappedTarget(buffer, 0);
  assert.strictEqual(analysis.entry.key, '/Users/me/launch/a-long-folder-name/more-notes.md');
  assert.deepStrictEqual(analysis.segments.map(({ row }) => row), [0, 1, 2, 3]);
  assert.strictEqual(analysis.segments.map(({ text }) => text).join(''), analysis.entry.key);
  assert.strictEqual(rendererWrappedRunStart(buffer, 2), 0);
});

test('reconstructs a review link wrapped over three rows', () => {
  assert.deepStrictEqual(
    keys(extractViewerCandidates('review:///home/me/.git/review/\n  work-long-name/work-long-\n  name.md\n')),
    ['review:review:///home/me/.git/review/work-long-name/work-long-name.md']
  );
});

test('history lists opened viewers first, most recent first, then printed candidates', () => {
  const history = new ViewerHistory();
  history.merge([
    { kind: 'url', key: 'A' },
    { kind: 'url', key: 'B' },
    { kind: 'md', key: 'C.md' },
  ]);
  assert.deepStrictEqual(keys(history.entries()), ['url:A', 'url:B', 'md:C.md']);
  assert.deepStrictEqual(history.entries().map((entry) => entry.viewed), [false, false, false]);

  history.record({ kind: 'md', key: 'C.md' });
  history.record({ kind: 'url', key: 'B' });
  assert.deepStrictEqual(keys(history.entries()), ['url:B', 'md:C.md', 'url:A']);
  assert.deepStrictEqual(history.entries().map((entry) => entry.viewed), [true, true, false]);
  assert.deepStrictEqual(history.current, { kind: 'url', key: 'B' });
});

test('the viewed tier is the path back: with the open viewer left out, row one is one hop, row two is two', () => {
  const history = new ViewerHistory();
  for (const key of ['A.md', 'B.md', 'C.md']) history.record({ kind: 'md', key });
  const back = history.entries().filter((entry) => !sameViewer(entry, history.current));
  assert.deepStrictEqual(keys(back), ['md:B.md', 'md:A.md']);
});

test('a doc opened through a link, never printed, stays in the viewed tier across a merge', () => {
  const history = new ViewerHistory();
  history.record({ kind: 'md', key: 'linked.md' });
  history.merge([{ kind: 'url', key: 'A' }, { kind: 'url', key: 'B' }]);
  assert.deepStrictEqual(keys(history.entries()), ['md:linked.md', 'url:A', 'url:B']);
  assert.deepStrictEqual(history.current, { kind: 'md', key: 'linked.md' });
});

test('merge replaces the printed tier whole', () => {
  const history = new ViewerHistory();
  history.merge([{ kind: 'url', key: 'A' }, { kind: 'url', key: 'B' }]);
  history.merge([{ kind: 'url', key: 'B' }, { kind: 'url', key: 'C' }]);
  assert.deepStrictEqual(keys(history.entries()), ['url:B', 'url:C']);
});

test('dismissing the open viewer drops it from the viewed tier but not from the printed one', () => {
  const history = new ViewerHistory();
  history.merge([{ kind: 'md', key: 'A.md' }, { kind: 'md', key: 'B.md' }]);
  history.record({ kind: 'md', key: 'A.md' });
  history.record({ kind: 'md', key: 'B.md' });
  history.dismissCurrent();
  assert.strictEqual(history.current, null);
  assert.deepStrictEqual(keys(history.entries()), ['md:A.md', 'md:B.md']);
  assert.deepStrictEqual(history.entries().map((entry) => entry.viewed), [true, false]);
});

test('remove drops an entry from both tiers and clears the cursor when it was open', () => {
  const history = new ViewerHistory();
  history.merge([{ kind: 'md', key: 'missing.md' }, { kind: 'url', key: 'valid' }]);
  history.record({ kind: 'md', key: 'missing.md' });
  history.remove({ kind: 'md', key: 'missing.md' });
  assert.strictEqual(history.current, null);
  assert.deepStrictEqual(keys(history.entries()), ['url:valid']);
});

test('the viewed tier is capped at the limit, oldest dropped', () => {
  const history = new ViewerHistory({ limit: 2 });
  for (const key of ['A', 'B', 'C']) history.record({ kind: 'url', key });
  assert.deepStrictEqual(keys(history.entries()), ['url:C', 'url:B']);
});

test('negative validation stays rejected until a fresh stream sighting', () => {
  const memory = new ViewerValidationMemory();
  const missing = { kind: 'md', key: 'missing.md' };
  const other = { kind: 'md', key: 'other.md' };

  memory.reject(missing);
  assert.strictEqual(memory.isRejected(missing), true);
  assert.strictEqual(memory.isRejected(other), false);

  memory.observe(missing);
  assert.strictEqual(memory.isRejected(missing), false);
});

test('match rows list every copy of a link with the row it starts on', () => {
  const link = 'review:///repo/.git/review/main/main.md';
  const rows = (buffer, startRow) => collectBufferViewerMatchRows(buffer, startRow)
    .filter(({ entry }) => entry.kind === 'review' && entry.key === link)
    .map(({ row }) => row);
  assert.deepStrictEqual(rows(fakeBuffer([])), []);
  assert.deepStrictEqual(rows(fakeBuffer([
    { text: `Review: ${link}` },
    { text: 'other output' },
    { text: `Updated the review: ${link}` },
    { text: `${link} and ${link}` },
  ])), [0, 2, 3, 3]);
});

test('a soft-wrapped copy and the tolerated spaced form are one match each on their head row', () => {
  const link = 'review:///repo/.git/review/feature/feature.md';
  const buffer = fakeBuffer([
    { text: 'noise' },
    { text: 'Review: review:///repo/.git/review/' },
    { text: 'feature/feature.md', wrapped: true },
    { text: 'Again: review:// /repo/.git/review/feature/feature.md' },
  ]);
  assert.deepStrictEqual(collectBufferViewerMatchRows(buffer), [
    { entry: { kind: 'review', key: link }, row: 1 },
    { entry: { kind: 'review', key: link }, row: 3 },
  ]);
});

test('a renderer hard-wrapped copy is one match on its head row', () => {
  const buffer = fakeBuffer([
    { text: 'Review: review:///repo/.git/review/feature/' },
    { text: '  feature.md' },
  ]);
  assert.deepStrictEqual(collectBufferViewerMatchRows(buffer), [
    { entry: { kind: 'review', key: 'review:///repo/.git/review/feature/feature.md', rendererWrapped: true }, row: 0 },
  ]);
});

test('a window start inside a wrapped line widens to the line start', () => {
  const link = 'review:///repo/.git/review/main/main.md';
  const buffer = fakeBuffer([
    { text: `old: ${link}` },
    { text: 'Review: review:///repo/.git/review/' },
    { text: 'main/main.md', wrapped: true },
    { text: 'tail' },
  ]);
  const keys = (startRow) => collectBufferViewerMatchRows(buffer, startRow).map(({ entry, row }) => `${row}:${entry.key}`);
  assert.deepStrictEqual(keys(2), [`1:${link}`]);
  assert.deepStrictEqual(keys(3), []);
  assert.deepStrictEqual(keys(0), [`0:${link}`, `1:${link}`]);
});

run();
