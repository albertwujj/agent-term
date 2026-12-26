const {
  findAnchorForLine,
  findAnchorsForRange,
  findHeadingByFragment,
  getSectionHierarchyForLine,
  renderMarkdownDocument,
} = require('../src/markdown-render');

let passed = 0;
let failed = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'Assertion failed');
}

function assertEqual(actual, expected, msg = '') {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr !== expectedStr) {
    throw new Error(`${msg}\n    Expected: ${expectedStr}\n    Actual:   ${actualStr}`);
  }
}

async function runTests() {
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`PASS ${name}`);
      passed++;
    } catch (e) {
      console.log(`FAIL ${name}`);
      console.log(`  ${e.message}`);
      failed++;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

console.log('\n--- markdown render ---\n');

test('renders markdown HTML with anchor metadata on blocks', () => {
  const doc = renderMarkdownDocument([
    '# Title',
    '',
    'First paragraph.',
    '',
    '- item one',
  ].join('\n'));

  assert(doc.html.includes('<h1'), 'heading should render');
  assert(doc.html.includes('<p'), 'paragraph should render');
  assert(doc.html.includes('data-md-anchor-id='), 'anchors should be embedded');
  assert(doc.anchors.length >= 3, 'expected heading, paragraph, and list anchors');
});

test('findAnchorForLine prefers the closest rendered block for a source line', () => {
  const doc = renderMarkdownDocument([
    '# Title',
    '',
    'Line one of a paragraph',
    'line two of the same paragraph.',
    '',
    'Next paragraph.',
  ].join('\n'));

  const anchor = findAnchorForLine(doc.anchors, 4);
  assert(anchor, 'expected anchor');
  assertEqual(anchor.type, 'paragraph_open');
  assertEqual(anchor.startLine, 3);
  assertEqual(anchor.endLine, 4);
});

test('findAnchorsForRange takes the innermost blocks a line range reaches, in order', () => {
  const doc = renderMarkdownDocument([
    '# Title', //            1
    '', //                   2
    'One paragraph', //      3
    'on two lines.', //      4
    '', //                   5
    '> A quoted', //         6
    '> paragraph.', //       7
    '', //                   8
    '- an item', //          9
    '  - a nested item', // 10
    '- another item', //    11
    '', //                  12
    'Last.', //             13
  ].join('\n'));
  const kinds = (from, to) => findAnchorsForRange(doc.anchors, from, to).map((a) => `${a.type}:${a.startLine}`);
  assertEqual(kinds(4, 4).join(' '), 'paragraph_open:3', 'a line inside a paragraph is the paragraph');
  assertEqual(kinds(3, 7).join(' '), 'paragraph_open:3 paragraph_open:6', 'the quote\'s paragraph, not the quote');
  assertEqual(kinds(9, 9).join(' '), 'list_item_open:9', 'an item\'s first line is the item, nested list and all');
  assertEqual(kinds(10, 11).join(' '), 'list_item_open:10 list_item_open:11', 'the nested item and the next');
  assertEqual(kinds(7, 1).join(' '), 'heading_open:1 paragraph_open:3 paragraph_open:6', 'a range given backwards');
  assertEqual(kinds(5, 5).join(' '), '', 'a blank line between blocks covers none');
  assertEqual(kinds(40, 50).join(' '), '', 'past the end covers none');
});

test('findAnchorForLine falls forward when the requested line is blank', () => {
  const doc = renderMarkdownDocument([
    '# Title',
    '',
    'Paragraph after blank.',
  ].join('\n'));

  const anchor = findAnchorForLine(doc.anchors, 2);
  assert(anchor, 'expected anchor');
  assertEqual(anchor.startLine, 3);
});

test('extracts section hierarchy for a target line', () => {
  const doc = renderMarkdownDocument([
    '# Top',
    '',
    'Intro.',
    '',
    '## Details',
    '',
    'Text.',
  ].join('\n'));

  assertEqual(getSectionHierarchyForLine(doc.headings, 7), ['Top', 'Details']);
  assertEqual(getSectionHierarchyForLine(doc.headings, 3), ['Top']);
});

test('a heading carries GitHub\'s id for it and its block\'s anchor', () => {
  const doc = renderMarkdownDocument([
    '# r/ClaudeCode tip post — the combined view (working doc)',
    '',
    '## Where this stands',
    '',
    '## The `code` and **bold** & [link](x) ![img](y.png)',
    '',
    '## Repeat',
    '',
    '## Repeat',
    '',
    '## Café 中文 snake_case',
  ].join('\n'));

  assertEqual(doc.headings.map((h) => h.slug), [
    'rclaudecode-tip-post--the-combined-view-working-doc',
    'where-this-stands',
    'the-code-and-bold--link-',
    'repeat',
    'repeat-1',
    'café-中文-snake_case',
  ]);
  for (const heading of doc.headings) {
    const anchor = doc.anchors.find((a) => a.id === heading.anchorId);
    assert(anchor && anchor.type === 'heading_open' && anchor.startLine === heading.startLine,
      `heading ${heading.slug} names its own block`);
  }
});

test('a #fragment finds the heading GitHub would scroll to', () => {
  const doc = renderMarkdownDocument('# Intro\n\n## Where this stands\n\n## Repeat\n\n## Repeat\n\n## Café\n');
  assertEqual(findHeadingByFragment(doc.headings, 'where-this-stands').startLine, 3);
  assertEqual(findHeadingByFragment(doc.headings, 'Where-This-Stands').startLine, 3, 'written in other case');
  assertEqual(findHeadingByFragment(doc.headings, 'repeat-1').startLine, 7, 'the second of two');
  // markdown-it percent-encodes a link's non-ASCII.
  assertEqual(findHeadingByFragment(doc.headings, 'caf%C3%A9').startLine, 9);
  assertEqual(findHeadingByFragment(doc.headings, 'nowhere'), null);
  assertEqual(findHeadingByFragment(doc.headings, ''), null);
});

test('renders fenced code as an anchored pre block', () => {
  const doc = renderMarkdownDocument([
    '```js',
    'const x = 1;',
    '```',
  ].join('\n'));

  const anchor = findAnchorForLine(doc.anchors, 2);
  assert(anchor, 'expected code anchor');
  assertEqual(anchor.type, 'fence');
  assert(doc.html.includes('<pre'), 'expected pre tag');
  assert(doc.html.includes('data-source-start-line="1"'), 'pre should carry line metadata');
});

test('rewrites relative image srcs against the doc directory with a version query', () => {
  const doc = renderMarkdownDocument(
    '![chart](images/chart.png)',
    { rootUrl: 'file://', docDir: '/home/developer/proj', version: 1234 },
  );

  assert(
    doc.html.includes('src="file:///home/developer/proj/images/chart.png?v=1234"'),
    `expected rewritten src, got: ${doc.html}`,
  );
});

test('rewrites absolute image srcs against the platform root URL', () => {
  const doc = renderMarkdownDocument(
    '![chart](/home/developer/out/chart.png)',
    { rootUrl: 'file://wsl.localhost/Ubuntu', docDir: '/home/developer/proj' },
  );

  assert(
    doc.html.includes('src="file://wsl.localhost/Ubuntu/home/developer/out/chart.png"'),
    `expected UNC file URL, got: ${doc.html}`,
  );
});

test('an image on a Windows drive goes by the drive, which Windows refuses through the distro', () => {
  const doc = renderMarkdownDocument('![chart](out/chart.png)', { rootUrl: 'file://wsl.localhost/Ubuntu', docDir: '/mnt/c/proj' });
  assert(doc.html.includes('src="file:///C:/proj/out/chart.png"'), `expected the drive, got: ${doc.html}`);
});

test('normalizes dot segments in image paths', () => {
  const doc = renderMarkdownDocument(
    '![chart](../assets/./chart.png)',
    { rootUrl: 'file://', docDir: '/home/developer/proj/docs' },
  );

  assert(
    doc.html.includes('src="file:///home/developer/proj/assets/chart.png"'),
    `expected normalized path, got: ${doc.html}`,
  );
});

test('leaves remote image srcs untouched', () => {
  const doc = renderMarkdownDocument(
    '![remote](https://example.com/pic.png)',
    { rootUrl: 'file://', docDir: '/home/developer', version: 99 },
  );

  assert(
    doc.html.includes('src="https://example.com/pic.png"'),
    `expected untouched remote src, got: ${doc.html}`,
  );
  assert(!doc.html.includes('v=99'), 'remote src should not get a version query');
});

test('leaves image srcs untouched without image options', () => {
  const doc = renderMarkdownDocument('![chart](images/chart.png)');

  assert(
    doc.html.includes('src="images/chart.png"'),
    `expected raw src, got: ${doc.html}`,
  );
});

test('does not double-encode pre-encoded image paths', () => {
  const doc = renderMarkdownDocument(
    '![shot](<my shot.png>)',
    { rootUrl: 'file://', docDir: '/home/developer' },
  );

  assert(
    doc.html.includes('src="file:///home/developer/my%20shot.png"'),
    `expected single-encoded src, got: ${doc.html}`,
  );
});

test('collects resolved local image paths, decoded and deduped, remote excluded', () => {
  const doc = renderMarkdownDocument(
    [
      '![a](images/chart.png)',
      '![b](/home/developer/out/pic.png)',
      '![c](<my shot.png>)',
      '![dupe](images/chart.png)',
      '![remote](https://example.com/pic.png)',
    ].join('\n\n'),
    { rootUrl: 'file://', docDir: '/home/developer/proj' },
  );

  assertEqual(
    doc.imagePaths,
    ['/home/developer/proj/images/chart.png', '/home/developer/out/pic.png', '/home/developer/proj/my shot.png'],
    'expected local paths only, decoded, deduped',
  );
});

test('collects no image paths without image options', () => {
  const doc = renderMarkdownDocument('![chart](images/chart.png)');
  assertEqual(doc.imagePaths, [], 'unresolvable srcs should collect nothing');
});

test('an image file mtime in versionByPath overrides the doc version', () => {
  const doc = renderMarkdownDocument(
    '![a](images/chart.png)\n\n![b](images/other.png)',
    {
      rootUrl: 'file://',
      docDir: '/home/developer/proj',
      version: 1234,
      versionByPath: new Map([['/home/developer/proj/images/chart.png', 5678]]),
    },
  );

  assert(
    doc.html.includes('src="file:///home/developer/proj/images/chart.png?v=5678"'),
    `expected per-image version, got: ${doc.html}`,
  );
  assert(
    doc.html.includes('src="file:///home/developer/proj/images/other.png?v=1234"'),
    `unmapped image should keep the doc version, got: ${doc.html}`,
  );
});

test('renders an HTML img run through the image pipeline, wrapper dropped', () => {
  const doc = renderMarkdownDocument([
    '# Shots',
    '',
    '<p>',
    '  <img src="assets/one.jpg" width="235" alt="first shot">',
    '  &nbsp;',
    '  <img src="assets/two.jpg" width="235" alt="second shot">',
    '</p>',
  ].join('\n'), { rootUrl: 'file://', docDir: '/docs' });

  assert(doc.html.includes('src="file:///docs/assets/one.jpg"'), `src should resolve like a markdown image, got: ${doc.html}`);
  assert(doc.html.includes('data-md-src="assets/one.jpg"'), 'authored src should be kept for image anchoring');
  assert(doc.html.includes('width="235"'), 'width should carry over');
  assert(doc.html.includes('alt="first shot"'), 'alt should carry over');
  assert(doc.html.includes('src="file:///docs/assets/two.jpg"'), 'every img in the run should render');
  assert(!doc.html.includes('&lt;p&gt;'), 'the p wrapper should not remain as literal text');
  assert(!doc.html.includes('&lt;img'), 'no literal img text should remain');
});

test('an HTML img mid-sentence renders inline with its text intact', () => {
  const doc = renderMarkdownDocument('Before <img src="pic.png" alt="x"> after.');

  assert(doc.html.includes('Before '), 'leading text kept');
  assert(doc.html.includes('<img src="pic.png"'), `image should render, got: ${doc.html}`);
  assert(doc.html.includes(' after.'), 'trailing text kept');
});

test('non-img HTML stays literal, and a src-less or event-laden img is defused', () => {
  const doc = renderMarkdownDocument([
    'A <span>tag</span> and <img width="10"> stay text.',
    '',
    '<img src="x.png" onerror="alert(1)" alt="evil">',
  ].join('\n'));

  assert(doc.html.includes('&lt;span&gt;'), 'span should stay literal text');
  assert(doc.html.includes('&lt;img width=&quot;10&quot;&gt;'), `src-less img should stay literal, got: ${doc.html}`);
  assert(doc.html.includes('<img src="x.png"'), 'img with src should render');
  assert(!doc.html.includes('onerror'), 'only src/alt/width/height may cross over');
});

test('a p wrapper around a run is dropped, and align="center" centers the paragraph', () => {
  const doc = renderMarkdownDocument('<p align="center">\njust prose\n</p>');

  assert(!doc.html.includes('&lt;p'), `the wrapper should not remain as literal text, got: ${doc.html}`);
  assert(doc.html.includes('class="md-center md-anchor"'), `the paragraph should carry md-center, got: ${doc.html}`);
  assert(doc.html.includes('>just prose</p>'), `the wrapper's line breaks should go with it, got: ${doc.html}`);
  assert(doc.anchors.length === 1 && doc.anchors[0].type === 'paragraph_open', 'the paragraph stays the anchor');
});

test('an image caption authored the GitHub way renders as one centered paragraph', () => {
  const doc = renderMarkdownDocument([
    '<p align="center">',
    '<img src="assets/dock.png" width="50%" alt="dock tiles">',
    '<br><sub>On a Mac: one tile per session.</sub>',
    '</p>',
  ].join('\n'), { rootUrl: 'file://', docDir: '/docs' });

  assert(doc.html.includes('class="md-center md-anchor"'), `centered, got: ${doc.html}`);
  assert(doc.html.includes('src="file:///docs/assets/dock.png"'), 'the img inside still goes through the image pipeline');
  assert(doc.html.includes('width="50%"'), 'width should carry over');
  assert(doc.html.includes('<br>\n<sub>'), `br should be a hard break, got: ${doc.html}`);
  assert(doc.html.includes('<sub>On a Mac: one tile per session.</sub>'), `sub should render as sub, got: ${doc.html}`);
  assert(!doc.html.includes('&lt;'), `no literal tag text should remain, got: ${doc.html}`);
  assert(doc.anchors.length === 1 && doc.anchors[0].type === 'paragraph_open', 'the caption paragraph is the anchor');
});

test('sub and sup pair within a run; a stray open or close, and any other tag, stay literal', () => {
  const doc = renderMarkdownDocument(
    'H<sub>2</sub>O, x<sup>*2*</sup>, a <sub>lone open, a </sup>lone close, '
    + '<span>span</span>, <p>mid-run p</p>, <br/> and <BR /> break.',
  );

  assert(doc.html.includes('H<sub>2</sub>O'), `sub pair, got: ${doc.html}`);
  assert(doc.html.includes('x<sup><em>2</em></sup>'), `sup pair around emphasis, got: ${doc.html}`);
  assert(doc.html.includes('a &lt;sub&gt;lone open'), `stray open stays literal, got: ${doc.html}`);
  assert(doc.html.includes('a &lt;/sup&gt;lone close'), `stray close stays literal, got: ${doc.html}`);
  assert(doc.html.includes('&lt;span&gt;span&lt;/span&gt;'), 'span stays literal');
  assert(doc.html.includes('&lt;p&gt;mid-run p&lt;/p&gt;'), `a p that is not the run's wrapper stays literal, got: ${doc.html}`);
  assert((doc.html.match(/<br>\n/g) || []).length === 2, `both br spellings break, got: ${doc.html}`);
});

test('an image wrapped in an HTML link keeps its href, and the caption can be strong', () => {
  const doc = renderMarkdownDocument([
    '<p align="center">',
    '<a href="https://raw.example.com/docs/assets/loop.gif"><img src="assets/loop.gif" alt="a &amp; b"></a>',
    '<br><strong>Docs: what you propose</strong>',
    '</p>',
  ].join('\n'), { rootUrl: 'file://', docDir: '/docs' });

  assert(
    doc.html.includes('<a href="https://raw.example.com/docs/assets/loop.gif"><img src="file:///docs/assets/loop.gif"'),
    `the href should stay whole, not linkified inside the tag, got: ${doc.html}`,
  );
  assert(doc.html.includes('alt="a &amp; b"'), `an entity in an attribute decodes once, got: ${doc.html}`);
  assert(doc.html.includes('<strong>Docs: what you propose</strong>'), `strong pairs, got: ${doc.html}`);
  assert(!doc.html.includes('&lt;'), `no literal tag text should remain, got: ${doc.html}`);
});

test('an HTML link refuses what markdown-it would, and never nests another link', () => {
  const doc = renderMarkdownDocument(
    '<a href="javascript:alert(1)">bad</a>, '
    + '<a href="https://e.com">see https://f.com and [m](https://m.com)</a>, then https://g.com.',
  );

  assert(doc.html.includes('&lt;a href=&quot;javascript:alert(1)&quot;&gt;bad&lt;/a&gt;'), `javascript: stays literal, got: ${doc.html}`);
  assert(doc.html.includes('<a href="https://e.com">see https://f.com and m</a>'), `links inside keep only text, got: ${doc.html}`);
  assert(doc.html.includes('<a href="https://g.com">https://g.com</a>'), `linkify still works outside, got: ${doc.html}`);
});

test('a GitHub in-page marker renders as nothing, and a paragraph of markers alone is hidden', () => {
  const doc = renderMarkdownDocument([
    'Before.',
    '',
    '<a name="start-an-agent"></a>',
    '',
    '**Starting.** Text <a id="mid"></a>here, <a name="w">wrapped</a>, <a>bare</a>.',
  ].join('\n'));

  assert(!doc.html.includes('start-an-agent'), `the marker paragraph should render nothing, got: ${doc.html}`);
  assert(doc.anchors.map((a) => a.startLine).join() === '1,5', `the hidden paragraph takes no anchor, got: ${JSON.stringify(doc.anchors)}`);
  assert(doc.html.includes('Text here, wrapped, '), `an inline marker drops and keeps its content, got: ${doc.html}`);
  assert(doc.html.includes('&lt;a&gt;bare&lt;/a&gt;'), `an a with neither href nor name stays literal, got: ${doc.html}`);
});

test('every anchor names an element the renderer actually emits', () => {
  // markdown-it hides the paragraph inside a tight list item (the <li> carries
  // the text), so anchoring it would point a line jump at nothing. A loose
  // list's paragraphs render and keep their own anchors.
  const doc = renderMarkdownDocument([
    '# Title',
    '',
    '- tight one',
    '- tight two',
    '',
    '1. loose one',
    '',
    '2. loose two',
  ].join('\n'));

  for (const anchor of doc.anchors) {
    assert(
      doc.html.includes(`data-md-anchor-id="${anchor.id}"`),
      `anchor ${anchor.id} (${anchor.type} L${anchor.startLine}) has no rendered element`,
    );
  }
  const tight = findAnchorForLine(doc.anchors, 4);
  assertEqual(tight.type, 'list_item_open', 'tight list line should resolve to its <li>');
  assertEqual(tight.startLine, 4);
  const loose = findAnchorForLine(doc.anchors, 8);
  assertEqual(loose.type, 'paragraph_open', 'loose list line should resolve to its rendered <p>');
  assertEqual(loose.startLine, 8);
});

runTests();
