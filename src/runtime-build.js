const path = require('path');
const { writeFileAtomicSync } = require('./atomic-file');

// These are the only generated JavaScript files loaded at runtime. Keep their
// build definitions together so `npm run build` and an in-place dev relaunch
// cannot disagree about which code needs refreshing.
function runtimeBundleSpecs(srcDir, distDir) {
  return [
    {
      name: 'renderer',
      options: {
        entryPoints: [path.join(srcDir, 'renderer.js')],
        bundle: true,
        outfile: path.join(distDir, 'renderer.js'),
        platform: 'browser',
        format: 'iife',
      },
    },
    {
      name: 'remote web-viewer preload',
      options: {
        entryPoints: [path.join(srcDir, 'web-viewer-remote-preload.js')],
        bundle: true,
        outfile: path.join(distDir, 'web-viewer-remote-preload.js'),
        platform: 'node',
        format: 'cjs',
        external: ['electron'],
      },
    },
    {
      name: 'review web-viewer preload',
      options: {
        entryPoints: [path.join(srcDir, 'web-viewer-preload.js')],
        bundle: true,
        outfile: path.join(distDir, 'web-viewer-preload.js'),
        platform: 'node',
        format: 'cjs',
        external: ['electron'],
      },
    },
    {
      name: 'Chrome panel',
      options: {
        entryPoints: [path.join(srcDir, 'chrome-panel', 'start.js')],
        bundle: true,
        outfile: path.join(distDir, 'chrome-panel', 'panel.js'), // and panel.css, xterm's
        platform: 'browser',
        format: 'iife',
      },
    },
    ...['page.js', 'box.js', 'ground.js'].map((file) => ({
      name: `Chrome panel ${file}`,
      options: {
        entryPoints: [path.join(srcDir, 'chrome-panel', file)],
        bundle: true,
        outfile: path.join(distDir, 'chrome-panel', file),
        platform: 'browser',
        format: 'iife',
      },
    })),
    {
      name: 'Chrome panel helper',
      options: {
        entryPoints: [path.join(srcDir, 'panel', 'host.js')],
        bundle: true,
        outfile: path.join(distDir, 'chrome-panel', 'host.js'),
        platform: 'node',
        format: 'cjs',
      },
    },
  ];
}

// Every bundle is compiled before any is replaced, and each is replaced whole: a page
// that opens meanwhile, of a test beside this one, always finds them.
function rebuildBundleSpecs({ esbuild, fs, specs }) {
  const outputs = specs.map((spec) => spec.options.outfile);
  try {
    const built = specs.flatMap((spec) => esbuild.buildSync({ ...spec.options, write: false }).outputFiles);
    for (const file of outputs) fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const { path: file, contents } of built) writeFileAtomicSync(file, contents);
  } catch (err) {
    // No later launch can fall through to old code, or to old beside new.
    for (const file of outputs) fs.rmSync(file, { force: true });
    throw err;
  }
  return outputs;
}

function rebuildRuntimeBundles({ esbuild, fs, srcDir, distDir }) {
  return rebuildBundleSpecs({
    esbuild,
    fs,
    specs: runtimeBundleSpecs(srcDir, distDir),
  });
}

function rebuildWebViewerPreloads({ esbuild, fs, srcDir, distDir }) {
  return rebuildBundleSpecs({
    esbuild,
    fs,
    specs: runtimeBundleSpecs(srcDir, distDir).filter((spec) =>
      spec.name.includes('web-viewer preload')),
  });
}

module.exports = { runtimeBundleSpecs, rebuildRuntimeBundles, rebuildWebViewerPreloads };
