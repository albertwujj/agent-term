// Every E2E launch goes through this helper, including individually run tests.
// AppKit aborts before app JS runs if an inherited macOS sandbox denies its
// GUI services. Check from the Node test runner, without starting Electron or
// relying on agent environment variables (which may survive an approved run).
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// A source launch opens its shell where this names, and a run started from a
// terminal inside AgentTerm inherits that window's directory, so a test's relative
// paths would depend on who ran it. Tests open on the checkout unless they name
// their own directory in `env`, including those that spread process.env there.
export const CHECKOUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.AGENT_TERM_START_CWD = CHECKOUT_DIR;

// Playwright's keys never reach main's input watchers, so to main a test that
// only types has had no user since the window opened, and a long one would
// have its viewer band held to the split (src/main.js syncAway). Tests run
// with that bound out of reach unless they set their own.
if (!process.env.AGENT_TERM_AWAY_MS) process.env.AGENT_TERM_AWAY_MS = String(24 * 60 * 60 * 1000);

// A comment a test sends is numbered from the app's own counter
// (src/thread-ref-index.js), which is the user's: tests number theirs in a
// folder of their own.
if (!process.env.AGENT_TERM_THREAD_REFS_DIR) {
  process.env.AGENT_TERM_THREAD_REFS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-thread-refs-'));
}

// The app registers its Chrome panel's helper with the Chrome of whoever runs the
// test: off, but for the tests that bring a Chrome of their own.
process.env.AGENT_TERM_CHROME_PANEL = '0';

// The hub in the user's config is the one their phone shows: a test streams to none,
// or to one of its own that it names in `env`.
process.env.AGENT_STREAM_HUB_URL = '/';

// On macOS and Windows the windows are transparent, and leave the keyboard alone, and
// on macOS the Dock and the clipboard (unseen.cjs). A hidden window would not be drawn.
const UNSEEN_ARGS = ['-r', path.join(path.dirname(fileURLToPath(import.meta.url)), 'unseen.cjs')];

// On Linux a run has no window at all. Playwright's input reaches the page over
// the debugging protocol, so a test needs no screen, and a real window can take
// focus from whatever someone is typing in, whose keystrokes then land in the
// test's shell. AGENT_TERM_E2E_WINDOW=1 has the windows as a user would, on any system,
// for what cannot be checked without them.
const NO_WINDOW_ARGS = ['--ozone-platform=headless', '--ozone-override-screen-size=1920,1080'];
// WebGL without a GPU, as a window has. A test passing --disable-gpu is after the
// DOM renderer the terminal falls back to, whose text it can read.
const SOFTWARE_WEBGL_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
if (process.platform === 'linux' && !process.env.AGENT_TERM_E2E_WINDOW) {
  // The flags cover this process; a window the app opens by itself has none.
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;
}

const require = createRequire(import.meta.url);
const GUI_SERVICES = [
  'com.apple.coreservices.launchservicesd',
  'com.apple.windowserver.active',
];

function readBlockedMacGuiServices() {
  const koffi = require('koffi');
  const sandbox = koffi.load('/usr/lib/libsandbox.dylib');
  // macOS SPI, also declared by WebKit:
  // https://github.com/WebKit/WebKit/blob/main/Source/WTF/wtf/spi/darwin/SandboxSPI.h
  const check = sandbox.func('int sandbox_check(int pid, const char *operation, int type, ...)');
  const noReport = koffi.decode(sandbox.symbol('SANDBOX_CHECK_NO_REPORT', 'int'), 'int');
  const globalName = 2; // SANDBOX_FILTER_GLOBAL_NAME
  return GUI_SERVICES.filter(service => {
    // This is a variadic C call: its final argument must use the varargs ABI
    // on Apple Silicon, even though we always pass exactly one service name.
    const result = check(process.pid, 'mach-lookup', globalName | noReport, 'str', service);
    if (result < 0) throw new Error(`sandbox_check failed for ${service}: ${result}`);
    return result !== 0;
  });
}

// The app keeps its sessions, its limits on open windows and its logs in its data folder,
// which is the user's own unless the launch names another: a test that names none gets
// a fresh one.
function ownData(options) {
  const args = options.args || [];
  if (args.some((arg) => arg.startsWith('--user-data-dir='))) return options;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-e2e-data-'));
  process.on('exit', () => { try { fs.rmSync(folder, { recursive: true, force: true }); } catch {} });
  return { ...options, args: [`--user-data-dir=${folder}`, ...args] };
}

export function createElectronLauncher({
  platform = process.platform,
  readBlockedServices = readBlockedMacGuiServices,
  launch = options => _electron.launch(options),
} = {}) {
  return async function launchElectron(given) {
    const options = ownData(given);
    if (platform === 'darwin') {
      let blocked;
      try {
        blocked = readBlockedServices();
      } catch (cause) {
        const error = new Error(
          `[agent-term e2e EGUIACCESSCHECK] Could not check macOS GUI permissions: ${cause.message}\n`
          + 'Electron was not launched. Check the native koffi dependency and macOS sandbox probe.',
          { cause },
        );
        error.code = 'EGUIACCESSCHECK';
        throw error;
      }
      if (blocked.length) {
        const error = new Error(
          '[agent-term e2e EMACOSSANDBOX] E2E launch blocked: the macOS sandbox denies GUI access.\n'
          + `Denied mach-lookup: ${blocked.join(', ')}\n`
          + 'Electron was not launched; no UI assertions ran.\n'
          + 'Rerun the same test command from a normal desktop terminal or an approved unsandboxed execution.\n'
          + "Electron's --no-sandbox flag does not remove the parent macOS sandbox.",
        );
        error.code = 'EMACOSSANDBOX';
        throw error;
      }
    }
    if (platform !== 'linux' && !process.env.AGENT_TERM_E2E_WINDOW) return launch({ ...options, args: [...UNSEEN_ARGS, ...(options.args || [])] });
    if (platform === 'linux' && !process.env.AGENT_TERM_E2E_WINDOW) {
      const args = options.args || [];
      const webgl = args.includes('--disable-gpu') ? [] : SOFTWARE_WEBGL_ARGS;
      return launch({ ...options, args: [...NO_WINDOW_ARGS, ...webgl, ...args] });
    }
    return launch(options);
  };
}

export const launchElectron = createElectronLauncher();

// Main's log lines go to <userData>/logs/main-<pid>.log and never to the
// Electron process's stdout (src/main.js), so a test that reads them follows
// that file. `text` rereads it on every access: a check made right after an
// action, or after the app exits, sees every line written by then.
export async function followMainLog(app) {
  const ask = () => app.evaluate(({ app }) => ({ userData: app.getPath('userData'), pid: process.pid }));
  // While the app is starting, its answer can be lost ("Resulting promise was
  // garbage collected"): then it is asked again.
  let answer = null;
  for (let tries = 0; !answer; tries += 1) {
    try { answer = await ask(); } catch (error) {
      if (tries >= 20 || !/garbage collected|context was destroyed/i.test(error.message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const { userData, pid } = answer;
  const file = path.join(userData, 'logs', `main-${pid}.log`);
  return {
    get text() {
      try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
    },
  };
}
