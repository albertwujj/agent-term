// Tests for src/icon-render.js — pure JS helpers, runs in Node.

const assert = require('assert');
const { truncatePathsForTaskbar, extractPathsAndUrls, dockIconScript, dockLetterCandidates, dockWords, wrapWords, letterCandidates, pickerIconScript, shellIconScript } = require('../src/icon-render');
const { brandIconScript, waitingTitle } = require('../src/cli-icons');
const { folderName, shellTitle } = require('../src/folder-name');
const { createTaskbarIconRestorer } = require('../src/taskbar-icon');

let testsPassed = 0;
let testsFailed = 0;

function test(name, fn) {
  try { fn(); testsPassed++; console.log(`  ✓ ${name}`); }
  catch (err) {
    testsFailed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

console.log('icon-render');

// ---- truncatePathsForTaskbar — URLs ----

test('URL with a numeric leaf keeps the whole distinctive identifier', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Review https://github.com/owner/repo/issues/42'),
    'Review 42'
  );
});

test('Multiple URLs each shortened independently', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Compare https://a.com/x/y and https://b.org/z'),
    'Compare …y and …z'
  );
});

test('URL without path drops scheme and suffix', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Visit https://example.com'),
    'Visit example'
  );
});

test('URL with bare trailing slash drops scheme, suffix, and slash', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Visit https://example.com/'),
    'Visit example'
  );
});

test('http (no s) URL also keeps last two path chars', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Check http://localhost:8080/api/foo'),
    'Check …oo'
  );
});

test('Subdomain URL with path keeps last two path chars', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Read https://docs.github.com/foo/bar'),
    'Read …ar'
  );
});

test('GitHub PR URL keeps the whole PR number', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Review https://github.com/owner/repo/pull/1234'),
    'Review 1234'
  );
});

test('workflow invocation uses the target URL number as taskbar identity', () => {
  const prompt = '@ai/tasks/fix-ticket.md https://tracker.example.com/issues/10427036';
  const result = extractPathsAndUrls(prompt);
  assert.strictEqual(result.text, '10427036');
  assert.deepStrictEqual(letterCandidates(result.text), ['1042', '104', '10']);
  assert.deepStrictEqual(result.refs, [
    { kind: 'url', full: 'https://tracker.example.com/issues/10427036' },
    { kind: 'mention', full: '@ai/tasks/fix-ticket.md' },
  ]);
});

test('Gerrit change URLs keep the change number across patch sets', () => {
  for (const suffix of ['', '/2', '/12/', '/2?usp=submitted-together']) {
    assert.strictEqual(
      truncatePathsForTaskbar('Review https://review.example/gerrit/c/team/repo/+/10427036' + suffix),
      'Review 10427036'
    );
  }
  assert.strictEqual(truncatePathsForTaskbar('Review https://example.com/releases/2026/2'), 'Review 2');
});

test('bare workflow references use the target, including old joined capture', () => {
  const url = 'https://review.example/c/team/repo/+/10427036/2';
  for (const mention of ['@pr-rev', '@review.md', '@ai/review.md']) {
    for (const separator of [' ', ' · ']) {
      const result = extractPathsAndUrls(mention + separator + url);
      assert.strictEqual(result.text, '10427036');
      assert.deepStrictEqual(result.refs, [
        { kind: 'url', full: url },
        { kind: 'mention', full: mention },
      ]);
    }
  }
  assert.strictEqual(truncatePathsForTaskbar('@pr-rev · discuss this · ' + url), 'pr-rev · discuss this · 10427036');
});

// ---- truncatePathsForTaskbar — file paths ----

test('Deep unix path → filename stem', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Edit /home/developer/agent-term/src/main.js'),
    'Edit main'
  );
});

test('Filename extension stripped', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Open /usr/local/lib/python3/foo.py for me'),
    'Open foo for me'
  );
});

test('Tilde path → filename stem', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Look at ~/projects/foo/bar.py'),
    'Look at bar'
  );
});

test('Relative path with directory → filename stem', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Fix src/renderer/main.js'),
    'Fix main'
  );
});

test('Short absolute path keeps only basename', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Fix /etc/hosts'),
    'Fix hosts'
  );
});

test('Directory with trailing slash keeps basename and slash', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('cd /usr/local/bin/'),
    'cd bin/'
  );
});

test('Path at start of string is shortened', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('/home/developer/agent-term/file.txt'),
    'file'
  );
});

test('Filename without extension still preserved', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('chmod /home/developer/scripts/Makefile'),
    'chmod Makefile'
  );
});

// ---- truncatePathsForTaskbar — no-ops and mixed ----

test('Plain prompt with no URL or path is untouched', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Fix the auth bug in login.py'),
    'Fix the auth bug in login.py'
  );
});

test('URL and path in same prompt', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('See https://docs.foo/guide/intro and /home/me/agent-term/src/x.js'),
    'See …ro and x'
  );
});

test('Slash inside a URL is not double-shortened', () => {
  // URL shortening runs before path shortening and leaves no slash behind.
  assert.strictEqual(
    truncatePathsForTaskbar('Read https://github.com/foo/bar.md'),
    'Read …ar'
  );
});

test('@ file mention drops marker, scope, and extension', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Read @ai/build-api-guide.md'),
    'Read build-api-guide'
  );
});

test('@ mentions compact basenames, absolute paths, and directories too', () => {
  for (const [mention, compact] of [
    ['@review.md', 'review'], ['@pr-rev', 'pr-rev'], ['@.env', '.env'],
    ['@/tmp/work/review.md', 'review'], ['@C:\\work\\review.md', 'review'],
    ['@ai/tasks/', 'tasks/'],
  ]) {
    assert.deepStrictEqual(extractPathsAndUrls('Read ' + mention), {
      text: 'Read ' + compact, refs: [{ kind: 'mention', full: mention }],
    });
  }
  assert.strictEqual(truncatePathsForTaskbar('Contact dev@example.com about @review.md'), 'Contact dev@example.com about review');
});

test('extractPathsAndUrls keeps original refs while compacting display', () => {
  const result = extractPathsAndUrls('See https://github.com/y/x and @ai/guide.md and /tmp/work/main.js');
  assert.strictEqual(result.text, 'See …x and guide and main');
  assert.deepStrictEqual(result.refs, [
    { kind: 'url', full: 'https://github.com/y/x' },
    { kind: 'path', full: '/tmp/work/main.js' },
    { kind: 'mention', full: '@ai/guide.md' },
  ]);
});

test('Dotfile basename is preserved', () => {
  assert.strictEqual(
    truncatePathsForTaskbar('Edit /home/me/project/.env'),
    'Edit .env'
  );
});

test('Empty / null / non-string input normalised to empty string', () => {
  // Call sites concatenate the result into rendered strings (chrome bar,
  // thumbnail card), so non-string passthrough would produce literal
  // "null" / "undefined" / "42" in the UI. Normalise to '' instead.
  assert.strictEqual(truncatePathsForTaskbar(''), '');
  assert.strictEqual(truncatePathsForTaskbar(null), '');
  assert.strictEqual(truncatePathsForTaskbar(undefined), '');
  assert.strictEqual(truncatePathsForTaskbar(42), '');
});

// ---- dockIconScript — macOS Dock tile ----

test('dock tile with no hue and no brand glyph is the app tile: session rows on the neutral fill', () => {
  const script = dockIconScript();
  assert.ok(script.includes('oklch(40% 0.012 260)'));
  assert.ok(script.includes('rows: true'));
  for (const hue of [336, 192, 72]) assert.ok(script.includes(`oklch(65% 0.27 ${hue})`));
  assert.ok(!script.includes('oklch(69%'));
});

test('windows picker icon draws the same session rows on a transparent 256px canvas', () => {
  const script = pickerIconScript();
  assert.ok(script.includes('const C = 256'));
  assert.ok(script.includes('rows: true'));
  for (const hue of [336, 192, 72]) assert.ok(script.includes(`oklch(65% 0.27 ${hue})`));
  assert.ok(!script.includes('oklch(40% 0.012 260)'));
});

test('dock letter candidates never end in whitespace or a lone letter of a new word', () => {
  assert.deepStrictEqual(dockLetterCandidates('In case the build fails'), ['In', 'In', 'In']);
  assert.deepStrictEqual(dockLetterCandidates('I hit a wall'), ['I hi', 'I', 'I']);
  assert.deepStrictEqual(dockLetterCandidates('Why does the tunnel flap'), ['Why', 'Why', 'Wh']);
  assert.deepStrictEqual(dockLetterCandidates("I'd like a review"), ["I'd ", "I'd", "I'"].map(c => c.trimEnd()));
  assert.deepStrictEqual(dockLetterCandidates('Migrate the schema'), ['Migr', 'Mig', 'Mi']);
});

test('dock tile with a hue paints that hue and carries the letter candidates', () => {
  const script = dockIconScript({ hue: 48, letterCandidates: letterCandidates('Migrate the schema') });
  assert.ok(script.includes('oklch(69% 0.27 48)'));
  assert.ok(script.includes('["Migr","Mig","Mi"]'));
});

test('dock tile with a brand glyph uses the neutral fill and embeds the svg', () => {
  const script = dockIconScript({ brandSvg: '<svg id="brand"/>' });
  assert.ok(script.includes('oklch(40% 0.012 260)'));
  assert.ok(script.includes('<svg id=\\"brand\\"/>'));
  assert.ok(!script.includes('oklch(69%'));
});

test('a session with no name yet has the brand glyph on its hue', () => {
  const script = dockIconScript({ hue: 48, brandSvg: '<svg id="brand"/>' });
  assert.ok(script.includes('oklch(69% 0.27 48)'));
  assert.ok(script.includes('<svg id=\\"brand\\"/>'));
  assert.ok(brandIconScript('claude', 'oklch(65% 0.27 48)').includes('const hue = "oklch(65% 0.27 48)"'));
  assert.ok(brandIconScript('claude').includes('const hue = null'));
});

test('the brand glyph is for a tile without letters, as for a prompt in Chinese', () => {
  const tile = (prompt) => dockIconScript({ hue: 48, letterCandidates: dockLetterCandidates(prompt), brandSvg: '<svg id="brand"/>' });
  assert.ok(tile('修复窗口标题').includes('<svg id=\\"brand\\"/>'));
  assert.ok(!tile('fix the title').includes('<svg'));
});

test('the words of a tile are the prompt from its first word on, on one line', () => {
  assert.strictEqual(dockWords('"please fix\n  the syntax"'), 'Please fix the syntax"');
  assert.strictEqual(dockWords('修复窗口标题'), '修复窗口标题');
  assert.strictEqual(dockWords('...'), '');
  assert.strictEqual(dockWords(null), '');
  assert.ok(dockWords('word '.repeat(200)).length <= 160);
  const tile = (words) => dockIconScript({ hue: 48, letterCandidates: ['Migr', 'Mig', 'Mi'], words });
  for (const script of [tile('Migrate the schema'), tile('')]) new Function(script); // it parses
  assert.ok(tile('Migrate the schema').includes('const words = "Migrate the schema"'));
});

test('they break between words, and inside one only where a line cannot hold it', () => {
  const wrap = (text, wide, max = 4) => wrapWords(text, (line) => [...line].length <= wide, max);
  assert.deepStrictEqual(wrap('Rationalize viewer auto open, and shrink', 11), ['Rationalize', 'viewer auto', 'open, and', 'shrink']);
  assert.deepStrictEqual(wrap('Give me a list of movies', 9, 2), ['Give me a', 'list of']);
  assert.deepStrictEqual(wrap('See internationalization', 9), ['See', 'internati', 'onalizati', 'on']);
  assert.deepStrictEqual(wrap('修复窗口标题和图标', 4), ['修复窗口', '标题和图', '标']);
  assert.deepStrictEqual(wrap('🙂🙂🙂', 2), ['🙂🙂', '🙂']);
  assert.deepStrictEqual(wrap('', 9), []);
  assert.deepStrictEqual(wrap('agent-stream-hub', 11), ['agent-', 'stream-hub'], 'a folder, after its hyphen');
  assert.deepStrictEqual(wrap('open the agent-stream-hub', 11), ['open the', 'agent-', 'stream-hub'], 'though not where a space will do');
});

test('a shell has a prompt of its own on both, not the session rows', () => {
  for (const script of [dockIconScript({ shell: true }), shellIconScript()]) {
    assert.ok(script.includes('ctx.stroke()'));
    new Function(script); // it parses
  }
  assert.ok(dockIconScript({ shell: true }).includes('if (true)'));
  assert.ok(dockIconScript().includes('if (false)'));
});

test('on the taskbar it is smaller and lighter than a mark, and the Dock keeps its own', () => {
  const drawn = (script) => /ctx\.lineWidth = \((.*?)\) \* ([\d.]+);/.exec(script).slice(1);
  assert.deepStrictEqual(drawn(shellIconScript()), ['C * 0.6', '0.13']);
  assert.deepStrictEqual(drawn(dockIconScript({ shell: true })), ['tile * 0.56', '0.15']);
});

test('before a prompt the title has no name that the mark beside it says already', () => {
  assert.strictEqual(waitingTitle('claude'), 'waiting for prompt');
  assert.strictEqual(waitingTitle('codex'), 'waiting for prompt');
  assert.strictEqual(waitingTitle('another'), 'another — waiting for prompt');
});

test('a shell\'s title is its folder alone on the taskbar, on any machine', () => {
  for (const [title, shown] of [
    ['user@host: ~/projects/app', 'app'], ['user@host:~/projects/app/', 'app'], ['user@host: /srv/my files', 'my files'],
    ['user@host: ~', '~'], ['user@host: /', '/'],
    ['vim notes.md', 'vim notes.md'], ['user@host: vim ~/notes.md', 'user@host: vim ~/notes.md'], ['~/projects/app', '~/projects/app'], ['', ''],
  ]) assert.strictEqual(shellTitle(title), shown);
});

test('a window without a CLI has its folder on the Dock tile, as it is written', () => {
  assert.deepStrictEqual(['/Users/me/app', '/Users/me/app/', '/Users/me', '/', null].map((folder) => folderName(folder, '/Users/me')), ['app', 'app', '~', '/', '']);
  for (const shell of [true, false]) {
    const script = dockIconScript({ shell, words: 'app' });
    new Function(script); // it parses
    assert.ok(script.includes('const words = "app"') && script.includes('const hasHue = false'));
    assert.ok(/words: wordsTile\(0\)/.test(script));
  }
});

test('a prompt of several lines is one line on the taskbar', () => {
  assert.strictEqual(truncatePathsForTaskbar('improve the capture:\n1. only once'), 'improve the capture: 1. only once');
});

// ---- Windows taskbar icon restoration ----

test('taskbar icon restorer remembers and reapplies the last successful icon', () => {
  const applied = [];
  const logs = [];
  const timers = [];
  const icon = { id: 'Ch' };
  const restorer = createTaskbarIconRestorer({
    platform: 'win32',
    getWindow: () => ({ setIcon: value => applied.push(value), isDestroyed: () => false }),
    log: line => logs.push(line),
    setTimeoutFn: fn => { timers.push(fn); return { unref() {} }; },
  });

  assert.strictEqual(restorer.apply(icon), true);
  assert.strictEqual(restorer.scheduleRestore('resume'), true);
  assert.strictEqual(restorer.scheduleRestore('unlock-screen'), true);
  assert.strictEqual(timers.length, 1);
  timers[0]();

  assert.deepStrictEqual(applied, [icon, icon]);
  assert.ok(logs.includes('[taskbar-icon] reapplied source=resume+unlock-screen'));
});

test('taskbar icon restorer does not remember a failed apply', () => {
  let scheduled = 0;
  const restorer = createTaskbarIconRestorer({
    platform: 'win32',
    getWindow: () => ({ setIcon() { throw new Error('gone'); } }),
    setTimeoutFn: () => { scheduled++; return {}; },
  });

  assert.strictEqual(restorer.apply({ id: 'Ch' }), false);
  assert.strictEqual(restorer.scheduleRestore('resume'), false);
  assert.strictEqual(scheduled, 0);
});

test('taskbar icon restorer is inert off Windows', () => {
  let calls = 0;
  const restorer = createTaskbarIconRestorer({
    platform: 'linux',
    getWindow: () => ({ setIcon() { calls++; } }),
  });
  assert.strictEqual(restorer.apply({ id: 'Ch' }), false);
  assert.strictEqual(restorer.scheduleRestore('resume'), false);
  assert.strictEqual(calls, 0);
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
