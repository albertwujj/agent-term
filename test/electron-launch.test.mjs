import fs from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKOUT_DIR, createElectronLauncher } from './e2e/electron.mjs';

test('a test opens on the checkout, wherever the run was started from', () => {
  assert.equal(CHECKOUT_DIR, path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  assert.equal(process.env.AGENT_TERM_START_CWD, CHECKOUT_DIR);
});

test('a test is no session on the phone of whoever runs it', () => {
  const { STREAM_HUB_URL } = createRequire(import.meta.url)('../src/stream/config');
  assert.equal(STREAM_HUB_URL, '');
});

for (const service of ['com.apple.coreservices.launchservicesd', 'com.apple.windowserver.active']) {
  test(`a sandbox denial for ${service} prevents Electron from being spawned`, async () => {
    let launches = 0;
    const launch = createElectronLauncher({
      platform: 'darwin',
      readBlockedServices: () => [service],
      launch: () => { launches++; },
    });
    // --no-sandbox only affects Chromium; it cannot make this launch safe.
    await assert.rejects(launch({ args: ['--no-sandbox', '.'] }), error => {
      assert.equal(error.code, 'EMACOSSANDBOX');
      assert.ok(error.message.includes(service));
      assert.match(error.message, /Electron was not launched; no UI assertions ran/);
      assert.match(error.message, /Rerun the same test command/);
      return true;
    });
    assert.equal(launches, 0);
  });
}

test('an unavailable probe fails explicitly without attempting a GUI launch', async () => {
  const cause = new Error('native symbol unavailable');
  let launches = 0;
  const launch = createElectronLauncher({
    platform: 'darwin',
    readBlockedServices: () => { throw cause; },
    launch: () => { launches++; },
  });
  await assert.rejects(launch({}), error => {
    assert.equal(error.code, 'EGUIACCESSCHECK');
    assert.equal(error.cause, cause);
    assert.match(error.message, /native symbol unavailable/);
    return true;
  });
  assert.equal(launches, 0);
});

test('an allowed macOS launch opens unseen, and as it is to be watched', async (t) => {
  const options = { args: ['--user-data-dir=/data', '--no-sandbox', '.'], env: { CODEX_CI: '1' }, timeout: 1234 };
  const app = {};
  let passed;
  const launch = createElectronLauncher({
    platform: 'darwin',
    readBlockedServices: () => [],
    launch: given => { passed = given; return app; },
  });
  const watched = process.env.AGENT_TERM_E2E_WINDOW;
  t.after(() => { if (watched === undefined) delete process.env.AGENT_TERM_E2E_WINDOW; else process.env.AGENT_TERM_E2E_WINDOW = watched; });
  delete process.env.AGENT_TERM_E2E_WINDOW;
  assert.equal(await launch(options), app);
  const [flag, file, ...args] = passed.args;
  assert.equal(flag, '-r');
  assert.match(file, /unseen\.cjs$/);
  assert.deepEqual({ ...passed, args }, options);
  process.env.AGENT_TERM_E2E_WINDOW = '1';
  assert.equal(await launch(options), app);
  assert.equal(passed, options);
});

for (const platform of ['linux', 'win32']) {
  test(`${platform} launches without loading the macOS probe`, async () => {
    const app = {};
    const launch = createElectronLauncher({
      platform,
      readBlockedServices: () => { assert.fail('macOS probe must not run'); },
      launch: () => app,
    });
    assert.equal(await launch({}), app);
  });
}

test('a Linux launch has no window, so no keystroke from the desktop can reach it', async () => {
  let passed;
  const launch = createElectronLauncher({ platform: 'linux', launch: (options) => { passed = options; } });
  await launch({ args: ['--no-sandbox', '.'], timeout: 1234 });
  assert.ok(passed.args.includes('--ozone-platform=headless'), passed.args.join(' '));
  assert.deepEqual(passed.args.slice(-2), ['--no-sandbox', '.']);
  assert.equal(passed.timeout, 1234);
});

test('a Linux launch has WebGL unless the test asked for no GPU', async () => {
  let passed;
  const launch = createElectronLauncher({ platform: 'linux', launch: (options) => { passed = options; } });
  await launch({ args: ['.'] });
  assert.ok(passed.args.includes('--use-angle=swiftshader'), passed.args.join(' '));
  await launch({ args: ['--disable-gpu', '.'] });
  assert.ok(!passed.args.includes('--use-angle=swiftshader'), passed.args.join(' '));
});

test('AGENT_TERM_E2E_WINDOW shows the window, to watch a run', async () => {
  let passed;
  const options = { args: ['--user-data-dir=/data', '.'] };
  const launch = createElectronLauncher({ platform: 'linux', launch: (received) => { passed = received; } });
  process.env.AGENT_TERM_E2E_WINDOW = '1';
  try { await launch(options); } finally { delete process.env.AGENT_TERM_E2E_WINDOW; }
  assert.equal(passed, options);
});

test('a real launch failure is preserved instead of being reported as a sandbox denial', async () => {
  const failure = new Error('Playwright failed to connect');
  const launch = createElectronLauncher({
    platform: 'darwin',
    readBlockedServices: () => [],
    launch: async () => { throw failure; },
  });
  await assert.rejects(launch({}), error => error === failure);
});

test('Windows opens unseen as macOS does', async () => {
  const watched = process.env.AGENT_TERM_E2E_WINDOW;
  delete process.env.AGENT_TERM_E2E_WINDOW;
  try {
    let passed;
    await createElectronLauncher({ platform: 'win32', launch: given => { passed = given; } })({ args: ['--user-data-dir=/data', '.'] });
    assert.equal(passed.args[0], '-r');
    assert.match(passed.args[1], /unseen\.cjs$/);
    assert.deepEqual(passed.args.slice(2), ['--user-data-dir=/data', '.']);
  } finally { if (watched !== undefined) process.env.AGENT_TERM_E2E_WINDOW = watched; }
});

// docs/dev/development.md, "Tests leave the user alone".
test('no script opens a window of its own way, where the user would see it', () => {
  const read = (dir) => fs.readdirSync(new URL(dir, import.meta.url)).filter((name) => /\.(mjs|cjs|js)$/.test(name))
    .map((name) => [name, fs.readFileSync(new URL(dir + name, import.meta.url), 'utf8')]);
  for (const [name, source] of [...read('./e2e/'), ...read('./fixtures/')]) {
    if (name !== 'electron.mjs') {
      assert.doesNotMatch(source, /import\s*\{[^}]*\b_electron\b|[({,]\s*_electron\b[^)]*\}\s*=/, `${name} launches through launchElectron (electron.mjs)`);
    }
    assert.doesNotMatch(source, /headless:\s*false/, `${name} shows its browser only with AGENT_TERM_E2E_WINDOW`);
    for (const [, first] of source.matchAll(/new BrowserWindow\(\{\s*(\w+: \w+)/g)) {
      assert.equal(first, 'show: false', `${name} creates its window hidden, and then shows it`);
    }
  }
});

// A script left out of the run breaks without anyone hearing of it. A file that
// exports nothing is a test; the rest are what the tests share.
test('the end-to-end run has every script', () => {
  const run = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts['test:e2e'].split(' && ');
  const left = fs.readdirSync(new URL('./e2e/', import.meta.url)).filter((name) => name.endsWith('.mjs')
    && !/^export /m.test(fs.readFileSync(new URL(`./e2e/${name}`, import.meta.url), 'utf8'))
    && !run.includes(`node test/e2e/${name}`));
  assert.deepEqual(left, [], 'add it to test:e2e in package.json');
});

test('a launch that names no data folder gets one of its own, not the user\'s', async () => {
  const folders = [];
  const launch = createElectronLauncher({ platform: 'linux', launch: ({ args }) => { folders.push(args.find((arg) => arg.startsWith('--user-data-dir=')).slice(16)); } });
  await launch({ args: ['.'] });
  await launch({ args: ['.'] });
  await launch({ args: ['--user-data-dir=/data', '.'] });
  assert.ok(fs.statSync(folders[0]).isDirectory());
  assert.notEqual(folders[0], folders[1]);
  assert.equal(folders[2], '/data');
});
