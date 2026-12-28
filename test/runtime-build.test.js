const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rebuildRuntimeBundles, rebuildWebViewerPreloads } = require('../src/runtime-build');

let testsPassed = 0, testsFailed = 0;

function test(name, fn) {
  try {
    fn();
    testsPassed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    testsFailed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

console.log('runtime-build');

const RENDERER = 'renderer.js';
const PRELOADS = ['web-viewer-remote-preload.js', 'web-viewer-preload.js'];
const PANEL = ['panel.js', 'page.js', 'box.js', 'ground.js', 'host.js'].map((name) => path.join('chrome-panel', name));
const ALL = [RENDERER, ...PRELOADS, ...PANEL];

// A dist folder with old code in it, and an esbuild that compiles each bundle to 'new'.
function withDist(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-runtime-build-'));
  const srcDir = path.join(root, 'src');
  const distDir = path.join(root, 'dist');
  const read = (name) => { try { return fs.readFileSync(path.join(distDir, name), 'utf8'); } catch { return null; } };
  const builds = [];
  const esbuild = {
    buildSync(options) {
      builds.push(options);
      return { outputFiles: [{ path: options.outfile, contents: Buffer.from('new') }] };
    },
  };
  fs.mkdirSync(path.join(distDir, 'chrome-panel'), { recursive: true });
  for (const name of ALL) fs.writeFileSync(path.join(distDir, name), 'old');
  try { fn({ srcDir, distDir, read, builds, esbuild }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('replaces every runtime bundle, and says which', () => withDist(({ srcDir, distDir, read, builds, esbuild }) => {
  const outputs = rebuildRuntimeBundles({ esbuild, fs, srcDir, distDir });
  assert.deepStrictEqual(outputs, ALL.map((name) => path.join(distDir, name)));
  assert.deepStrictEqual(ALL.map(read), ALL.map(() => 'new'));
  assert.deepStrictEqual(fs.readdirSync(distDir).sort(), ['chrome-panel', RENDERER, ...PRELOADS].sort()); // nothing left over

  assert.deepStrictEqual(builds[0], {
    entryPoints: [path.join(srcDir, 'renderer.js')],
    bundle: true,
    outfile: path.join(distDir, 'renderer.js'),
    platform: 'browser',
    format: 'iife',
    write: false,
  });
  for (const [i, name] of PRELOADS.entries()) {
    assert.deepStrictEqual(builds[i + 1], {
      entryPoints: [path.join(srcDir, name)],
      bundle: true,
      outfile: path.join(distDir, name),
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      write: false,
    });
  }
}));

test('a page that opens while they compile finds every bundle', () => withDist(({ srcDir, distDir, read, esbuild }) => {
  const seen = [];
  rebuildRuntimeBundles({
    esbuild: { buildSync(options) { seen.push(ALL.map(read)); return esbuild.buildSync(options); } },
    fs, srcDir, distDir,
  });
  assert.strictEqual(seen.length, ALL.length);
  for (const files of seen) assert.deepStrictEqual(files, ALL.map(() => 'old'));
}));

test('builds into a folder that is not there yet', () => withDist(({ srcDir, distDir, read, esbuild }) => {
  fs.rmSync(distDir, { recursive: true });
  rebuildRuntimeBundles({ esbuild, fs, srcDir, distDir });
  assert.deepStrictEqual(ALL.map(read), ALL.map(() => 'new'));
}));

test('the preload-only build replaces both webview preloads and nothing else', () => withDist(({ srcDir, distDir, read, esbuild }) => {
  const outputs = rebuildWebViewerPreloads({ esbuild, fs, srcDir, distDir });
  assert.deepStrictEqual(outputs, PRELOADS.map((name) => path.join(distDir, name)));
  assert.deepStrictEqual(ALL.map(read), ALL.map((name) => (PRELOADS.includes(name) ? 'new' : 'old')));
}));

test('a failed build leaves no bundle, old or new, to fall back to', () => {
  for (const failing of [1, 2, ALL.length]) withDist(({ srcDir, distDir, read, builds, esbuild }) => {
    assert.throws(() => rebuildRuntimeBundles({
      esbuild: { buildSync(options) {
        if (builds.length === failing - 1) throw new Error('synthetic build failure');
        return esbuild.buildSync(options);
      } },
      fs, srcDir, distDir,
    }), /synthetic build failure/);
    assert.deepStrictEqual(ALL.map(read), ALL.map(() => null));
  });
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
