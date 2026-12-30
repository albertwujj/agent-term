// The Chrome panel's parts that need no window: the messages, who has the
// terminal, and the old copy a change of width leaves.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Terminal } = require('@xterm/xterm');
const { createSwitched } = require('../src/panel/switched');
const { tabRows } = require('../src/panel/cover');
const { SEEN_FILE, line, lineReader, nativeFrame, nativeFrames, nativeReader, parts, piecer } = require('../src/panel/wire');
const { createPanelServer } = require('../src/panel/server');
const { dropStale, putBack, remember } = require('../src/repaint');
const { createRegrid } = require('../src/regrid');
const { createPanelHold, endsMidSequence } = require('../src/panel/page');
const { linksIn, linkAt, putLinks } = require('../src/panel/links');
const { createForeground } = require('../src/win-foreground');
const { createPanelOffer } = require('../src/panel/offer');
const { pageOf, tabFor } = require('../src/panel/page-match');
const { extensionId, hasChrome, launcher, setUpPanel } = require('../src/panel/setup');
const { rowOfSpot, spotAt } = require('../src/panel/spot');

test('messages come whole however the stream is cut', () => {
  const sent = [{ type: 'a', data: '漢字\n\x1b[0m' }, { type: 'b' }];
  const heard = [];
  const native = nativeReader((message) => heard.push(message));
  for (const byte of Buffer.concat(sent.map(nativeFrame))) native(Buffer.from([byte]));
  const lines = lineReader((message) => heard.push(message));
  for (const ch of sent.map(line).join('')) lines(ch);
  assert.deepEqual(heard, [...sent, ...sent]);
});

test('a long text is cut under Chrome\'s limit and never inside a character', () => {
  const text = 'a😀'.repeat(20);
  const cut = parts(text, 4);
  assert.equal(cut.join(''), text);
  for (const part of cut) assert.ok(!/[\ud800-\udbff]$/.test(part), JSON.stringify(part));
  assert.ok(nativeFrame({ type: 'output', data: '\x1b'.repeat(100000) }).length < 1024 * 1024);
  // A picker's sessions can be more than that, in one message.
  const sent = [{ type: 'front', payload: ['漢字😀"\n'.repeat(300000)] }, { type: 'after' }];
  const frames = sent.flatMap(nativeFrames);
  assert.ok(frames.length > 2 && frames.every((frame) => frame.length < 1024 * 1024));
  const heard = [];
  const read = nativeReader(piecer((message) => heard.push(message)));
  for (const frame of frames) read(frame);
  assert.deepEqual(heard, sent);
});

test('an image as large as the panel sends goes through in no time', () => {
  const sent = { type: 'image', data: 'A'.repeat(50e6) };
  const began = Date.now();
  for (const [reader, bytes] of [[nativeReader, nativeFrame(sent)], [lineReader, line(sent)]]) {
    let length = 0;
    const read = reader((message) => { length = message.data.length; });
    for (let at = 0; at < bytes.length; at += 65536) read(bytes.slice(at, at + 65536));
    assert.equal(length, sent.data.length);
  }
  assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`); // each piece copied with all before it is minutes
});

test('output that stops inside an escape sequence is told', () => {
  for (const text of ['\x1b', '\x1b[3', '\x1b]0;title', '\x1bP$q', '\x1b(', 'x\x1b[?20']) assert.equal(endsMidSequence(text), true, JSON.stringify(text));
  for (const text of ['', 'x', '\x1b[31mred', '\x1b]0;t\x07', '\x1b]0;t\x1b\\', '\x1b(B', '\x1b7']) assert.equal(endsMidSequence(text), false, JSON.stringify(text));
});

const session = { title: 'one', inSight: true };
async function withServer(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-'));
  const events = [];
  const server = createPanelServer({
    dir,
    describe: () => ({ ...session, usedAt: Date.now() }),
    onTake: (take) => events.push(['take', take.id, take.cols]),
    onInput: (data) => events.push(['input', data]),
    onReturn: (reason, comments, front) => events.push(['return', reason, ...(comments && comments.length ? [comments] : []), ...(front ? [front] : [])]),
    onFront: (name, args) => events.push(['act', name, args]),
    onMissed: (name, payload) => events.push(['missed', name, payload]),
    onUse: ({ page }) => events.push(['used', ...(page ? ['page'] : [])]),
    onOver: (over) => events.push(['over', over]),
    onPress: (press) => events.push(['press', press]),
    onImage: (data) => { events.push(['image', data]); return data === 'good'; },
    onWaiting: (comments) => { session.waiting = comments; },
    onElsewhere: (act) => events.push(['elsewhere', act]),
    onTabs: (tabs) => events.push(['tabs', tabs.map(({ id }) => id)]),
    onSelector: () => events.push(['selector']),
    onStart: ({ cli, url }) => events.push(['start', cli, url]),
    onResume: ({ id, tab }) => events.push(['resume', id, tab]),
    onReopen: (over) => events.push(['reopen', over]),
    startsIn: () => '/work/last',
    browser: () => session.browser || '',
  });
  await server.listen();
  const file = path.join(dir, 'windows', `${process.pid}.json`);
  const { address, token } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const join = (key = token) => {
    const heard = [];
    const socket = net.connect(address);
    socket.setEncoding('utf8');
    socket.on('data', lineReader((message) => heard.push(message)));
    socket.on('error', () => {});
    socket.write(line({ type: 'hello', token: key }));
    return { heard, socket, say: (message) => socket.write(line(message)) };
  };
  const until = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5)); assert.ok(check()); };
  try { await run({ server, events, join, until, file }); } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(fs.existsSync(file), false, 'a closed window leaves no endpoint');
}

test('a panel gets the copy, then only the output the copy does not hold', () => withServer(async ({ server, events, join, until, file }) => {
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const panel = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  server.output('one');
  server.output('two');
  server.copy({ id: 1, cols: 45, rows: 30, data: 'screen with one', after: 1 });
  server.output('three');
  await until(() => panel.heard.length === 8);
  assert.deepEqual(panel.heard.map((m) => m.data || m.type), ['description', 'copy', 'screen with one', 'elsewhere', 'copied', 'in-front', 'two', 'three']);
  panel.say({ type: 'input', data: 'k' });
  await until(() => events.length === 2);
  panel.socket.destroy();
  await until(() => events.length === 3);
  assert.deepEqual(events, [['take', 1, 45], ['input', 'k'], ['return', 'closed']]);
}));

test('a session on a page can be asked of a window whose terminal is elsewhere, and the folder of its shell is told', () => withServer(async ({ server, events, join, until }) => {
  const panel = join();
  panel.say({ type: 'describe' });
  await until(() => panel.heard.length === 1);
  assert.equal(panel.heard[0].startsIn, '/work/last');
  panel.say({ type: 'start', cli: 'claude', url: 'https://example.com/pull/1' });
  await until(() => events.length);
  assert.deepEqual(events, [['start', 'claude', 'https://example.com/pull/1']]);
  panel.say({ type: 'resume', id: 4, tab: 9 }); // as can the one that was left there
  await until(() => events.length === 2);
  assert.deepEqual(events.pop(), ['resume', 4, 9]);
  const stranger = join('another key');
  stranger.say({ type: 'start', cli: 'claude', url: 'https://example.com/pull/1' });
  await new Promise((resolve) => stranger.socket.once('close', resolve));
  assert.equal(events.length, 1);

  panel.say({ type: 'take', cols: 40 });
  await until(() => events.some(([name]) => name === 'take'));
  const told = () => panel.heard.filter(({ type }) => type === 'description').at(-1).shell;
  try {
    for (const shell of ['/work/a', '/work/b', null]) {
      session.shell = shell;
      server.tellName();
      await until(() => told() === shell);
    }
  } finally { delete session.shell; }
}));

test('the window and the panel know what waits in the other', () => withServer(async ({ server, events, join, until }) => {
  const one = { comment: 'one', selectedText: 'x', place: null };
  const said = (panel) => panel.heard.filter((m) => m.type === 'elsewhere').map((m) => m.count);
  server.tellElsewhere({ count: 2, can: 2, name: 'notes.md' });
  const panel = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  server.copy({ id: 1, cols: 45, rows: 30, data: '', after: 0, comments: [one] });
  await until(() => said(panel).join() === '2');
  assert.deepEqual(session.waiting, [one], 'what went along is still known here');
  server.tellElsewhere({ count: 3, can: 3, name: 'notes.md' });
  await until(() => said(panel).join() === '2,3');
  panel.say({ type: 'waiting', comments: [one, one] });
  await until(() => session.waiting.length === 2);
  panel.say({ type: 'elsewhere', act: 'discard' });
  await until(() => events.length === 2);
  assert.deepEqual(events[1], ['elsewhere', 'discard']);
  // Sent from the window: they are gone there before the terminal is back.
  server.dropComments();
  await until(() => panel.heard.some((m) => m.type === 'drop'));
  assert.deepEqual(session.waiting, []);
  server.giveBack('sent');
  assert.deepEqual(events[2], ['return', 'sent']);
}));

test('comments that wait are where the terminal is, whatever ends the panel', () => withServer(async ({ server, events, join, until }) => {
  const [one, two, three] = ['one', 'two', 'three'].map((comment) => ({ comment, selectedText: 'x', place: null }));
  const panel = join();
  const other = join();
  const copied = async (socket, id, comments) => {
    server.copy({ id, cols: 45, rows: 30, data: '', after: 0, comments });
    await until(() => socket.heard.some((m) => m.type === 'copied'));
    return socket.heard.filter((m) => m.type === 'waiting').map((m) => m.comment);
  };
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  assert.deepEqual(await copied(panel, 1, [one, two]), [one, two], 'they come with the copy');
  panel.say({ type: 'waiting', comments: [two, three] });
  other.say({ type: 'waiting', comments: [] }); // it has no say
  panel.say({ type: 'input', data: 'k' });
  await until(() => events.length === 2);
  other.say({ type: 'take', cols: 50 });
  await until(() => events.length === 3);
  assert.deepEqual(await copied(other, 2, [one, two]), [two, three], 'another panel gets what this one had last');
  other.socket.destroy();
  await until(() => events.length === 4);
  assert.deepEqual(events[3], ['return', 'closed', [two, three]]);
  // Gone before the copy came: the window keeps its own.
  const third = join();
  third.say({ type: 'take', cols: 45 });
  await until(() => events.length === 5);
  third.socket.destroy();
  await until(() => events.length === 6);
  assert.deepEqual(events[5], ['return', 'closed']);
}));

test('what stands in front of the terminal goes with it, and what happens there', () => withServer(async ({ server, events, join, until }) => {
  const state = (text) => ({ picker: { text }, strip: null, band: null, code: null });
  assert.equal(server.front('show-picker', 0), false, 'the window has the terminal');
  const panel = join();
  const other = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  assert.equal(server.front('new-code', 1), true);
  server.copy({ id: 1, cols: 45, rows: 30, data: '', after: 0, front: state('a'), picker: ['its sessions'] });
  server.front('session-ended');
  const inFront = (socket) => socket.heard.filter((m) => /front/.test(m.type)).map((m) => [m.type, m.state ? m.state.picker.text : m.name]);
  await until(() => inFront(panel).length === 3);
  assert.deepEqual(inFront(panel), [['in-front', 'a'], ['front', 'new-code'], ['front', 'session-ended']], 'what came before the copy is kept');
  assert.deepEqual(panel.heard.find((m) => m.type === 'in-front').picker, ['its sessions']);
  panel.say({ type: 'front', state: state('b') });
  other.say({ type: 'front', state: state('c') }); // it has no say
  other.say({ type: 'act', name: 'pickerPick', args: [4] });
  other.say({ type: 'used' });
  panel.say({ type: 'act', name: 'pickerPick', args: [3] });
  panel.say({ type: 'used' });
  await until(() => events.length === 3);
  assert.deepEqual(events.slice(1), [['act', 'pickerPick', [3]], ['used']]);
  server.refresh();
  await until(() => events.length === 4);
  server.copy({ id: 2, cols: 45, rows: 30, data: '', after: 0, front: state('a') });
  await until(() => panel.heard.filter((m) => m.type === 'copied').length === 2);
  assert.equal(inFront(panel).length, 3, 'copied anew, the panel has its own');
  server.go(7);
  await until(() => panel.heard.some((m) => m.type === 'go' && m.id === '7'));
  other.say({ type: 'take', cols: 50 });
  await until(() => events.length === 5);
  server.copy({ id: 3, cols: 50, rows: 30, data: '', after: 0, front: state('a') });
  await until(() => inFront(other).length === 1);
  assert.deepEqual(inFront(other), [['in-front', 'b']], 'another panel gets what this one had last');
  server.giveBack('yield');
  assert.deepEqual(events[5], ['return', 'yield', state('b')]);
  // Gone before the copy came: the window has its own still, and hears the rest.
  const third = join();
  third.say({ type: 'take', cols: 45 });
  await until(() => events.length === 7);
  server.front('show-picker', 2);
  third.socket.destroy();
  await until(() => events.length === 9);
  assert.deepEqual(events.slice(7), [['return', 'closed'], ['missed', 'show-picker', 2]]);
}));

test('a start takes away what windows that crashed left, and nothing of those that run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-'));
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  fs.mkdirSync(path.join(dir, 'windows'));
  for (const pid of [gone, process.ppid]) {
    fs.writeFileSync(path.join(dir, 'windows', `${pid}.json`), '{}');
    fs.writeFileSync(path.join(dir, `${pid}.sock`), '');
  }
  const server = createPanelServer({ dir, describe: () => ({}), onTake() {}, onInput() {}, onComment() {}, onReturn() {} });
  try {
    await server.listen();
    assert.deepEqual(fs.readdirSync(path.join(dir, 'windows')).sort(), [`${process.pid}.json`, `${process.ppid}.json`].sort());
    assert.ok(!fs.existsSync(path.join(dir, `${gone}.sock`)) && fs.existsSync(path.join(dir, `${process.ppid}.sock`)));
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a window that is hidden has its terminal, and none is taken from it', () => withServer(async ({ server, events, join, until }) => {
  const [panel, other, plain] = [join(), join(), join()];
  for (const one of [panel, other]) one.say({ type: 'near', at: 100 });
  panel.say({ type: 'take', cols: 45 });
  plain.say({ type: 'describe' });
  await until(() => events.length === 1 && plain.heard.length === 1);
  try {
    session.inSight = false;
    server.sightChanged();
    await until(() => panel.heard.some(({ type }) => type === 'returned') && other.heard.length);
    assert.deepEqual(panel.heard.slice(1), [{ type: 'sight', inSight: false }, { type: 'returned', reason: 'hidden' }]);
    assert.deepEqual([other.heard, plain.heard.length], [[{ type: 'sight', inSight: false }], 1]);
    panel.say({ type: 'take', cols: 45 }); // on its way as the window was hidden
    await until(() => panel.heard.length === 4);
    assert.deepEqual(events.slice(1), [['return', 'hidden']]);
    panel.say({ type: 'reopen', over: 'window:12:0' });
    panel.say({ type: 'reopen' });
    await until(() => events.length === 4);
    assert.deepEqual(events.slice(2), [['reopen', 'window:12:0'], ['reopen', 'none']]);
  } finally { session.inSight = true; }
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 5);
  panel.say({ type: 'let-go' }); // its last tab is closed
  await until(() => events.length === 6);
  assert.deepEqual(events.slice(4), [['take', 2, 45], ['return', 'closed']]);
}));

test('a window that closes asks the panel for its tabs, and has them close', () => withServer(async ({ server, join, until }) => {
  assert.deepEqual(await server.tabsToClose(), [], 'no panel');
  const panel = join();
  panel.say({ type: 'near', at: 100 }); // the terminal is not there
  panel.say({ type: 'describe' });
  await until(() => panel.heard.length === 1);
  const asks = () => panel.heard.filter(({ type }) => type === 'close-tabs').map(({ now }) => now);
  const tabs = [{ id: 5, title: 'Review', unsent: true }];
  const first = server.tabsToClose();
  await until(() => asks().length === 1);
  panel.say({ type: 'tabs-closing', tabs });
  assert.deepEqual(await first, tabs);
  const then = server.closeTabs();
  await until(() => asks().length === 2);
  assert.deepEqual(asks(), [false, true]);
  panel.socket.destroy(); // Chrome quits meanwhile
  assert.deepEqual(await then, []);
}));

test('a link goes to the panel that had the terminal, or else to the one used last', () => withServer(async ({ server, events, join, until }) => {
  assert.equal(await server.open('https://example.com/none'), false, 'no panel');
  const [older, newer, plain] = [join(), join(), join()];
  older.say({ type: 'near', at: 100 });
  newer.say({ type: 'near', at: 200 });
  plain.say({ type: 'describe' }); // one that only asks
  await until(() => plain.heard.length === 1);
  const goes = async (url, to, others) => {
    const opened = server.open(url);
    await until(() => to.heard.some((m) => m.type === 'open' && m.url === url));
    for (const other of others) other.say({ type: 'opened', ok: false }); // was not asked
    to.say({ type: 'opened', ok: true });
    assert.equal(await opened, true);
    assert.ok(!others.some(({ heard }) => heard.some((m) => m.url === url)));
  };
  await goes('https://example.com/1', newer, [older, plain]);
  older.say({ type: 'near', at: 300 });
  older.say({ type: 'describe' });
  await until(() => older.heard.some((m) => m.type === 'description'));
  await goes('https://example.com/2', older, [newer, plain]);
  newer.say({ type: 'take', cols: 45 });
  await until(() => events.some(([what]) => what === 'take'));
  await goes('https://example.com/3', newer, [older, plain]);
  const opened = server.open('https://example.com/4');
  newer.socket.destroy(); // closed before it could
  assert.equal(await opened, false);
  await goes('https://example.com/5', older, [plain]);
}));

test('a terminal left in Chrome for another waits there, with all that goes with it', () => withServer(async ({ server, events, join, until }) => {
  const panel = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  server.copy({ id: 1, cols: 45, rows: 30, data: 'screen', after: 0, comments: [], front: { strip: null } });
  panel.say({ type: 'waiting', comments: ['not sent'] });
  panel.say({ type: 'front', state: { picker: { text: 'abc' } } });
  await until(() => panel.heard.some((m) => m.type === 'in-front'));
  panel.say({ type: 'park' });
  await until(() => !server.shown());
  assert.ok(server.taken(), 'the window does not have it either');
  const before = panel.heard.length;
  server.output('said meanwhile');
  assert.equal(server.front('new-code', { uncommitted: false }), true, 'kept for the panel');
  server.refresh(); // which must not bring it back by itself
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 2);
  assert.deepEqual(events[1], ['take', 2, 45]);
  server.copy({ id: 2, cols: 45, rows: 30, data: 'screen, said meanwhile', after: 0 });
  await until(() => panel.heard.slice(before).some((m) => m.type === 'front'));
  const heard = panel.heard.slice(before).filter((m) => m.type !== 'description');
  assert.deepEqual(heard.map((m) => m.type), ['copy', 'output', 'waiting', 'elsewhere', 'copied', 'in-front', 'front']);
  assert.equal(heard[1].data, 'screen, said meanwhile');
  assert.equal(heard[2].comment, 'not sent');
  assert.deepEqual(heard[5].state, { picker: { text: 'abc' } });
  panel.say({ type: 'park' });
  await until(() => !server.shown());
  panel.socket.destroy(); // the panel closes with it waiting
  await until(() => events.length === 3);
  assert.deepEqual(events[2], ['return', 'closed', ['not sent'], { picker: { text: 'abc' } }]);
}));

test('one panel has the terminal at a time, and one without the token has nothing', () => withServer(async ({ server, events, join, until }) => {
  const stranger = join('no');
  stranger.say({ type: 'take', cols: 45 });
  stranger.say({ type: 'input', data: 'rm' });
  await until(() => stranger.socket.destroyed);
  assert.deepEqual(events, []);
  const first = join();
  first.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  const second = join();
  second.say({ type: 'take', cols: 50 });
  await until(() => events.length === 2 && first.heard.length === 2);
  assert.deepEqual(first.heard[1], { type: 'returned', reason: 'elsewhere' });
  first.say({ type: 'input', data: 'x' });
  first.say({ type: 'yield' });
  second.say({ type: 'input', data: 'y' });
  await until(() => events.length === 3);
  assert.deepEqual(events[2], ['input', 'y']);
  server.copy({ id: 1, cols: 45, rows: 30, data: 'late', after: 0 }); // the first take's
  server.giveBack('taken-back');
  await until(() => second.heard.length === 2);
  assert.deepEqual(second.heard[1], { type: 'returned', reason: 'taken-back' });
}));

test('the old copy a change of width leaves is taken out, and nothing else', async () => {
  const terminal = new Terminal({ cols: 120, rows: 12, scrollback: 1000, allowProposedApi: true });
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
  const said = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the answer has a sentence of its own, long enough that a narrow terminal wraps it.`);
  const box = (cols) => `${'─'.repeat(cols)}\r\n> \r\n${'─'.repeat(cols)}\r\n  ${cols} columns wide`;
  const all = () => {
    const out = [];
    for (let y = 0; y < terminal.buffer.active.length; y += 1) out.push(terminal.buffer.active.getLine(y).translateToString(true));
    return out.join('').replace(/\s/g, '');
  };
  await write(`${said.join('\r\n')}\r\n${box(120)}`);
  const early = terminal.registerMarker(5 - terminal.buffer.active.baseY - terminal.buffer.active.cursorY);
  const textAt = (mark) => terminal.buffer.active.getLine(mark.line).translateToString(true).slice(0, 7);
  const kept = textAt(early);
  for (const cols of [45, 120, 45, 120]) {
    const before = remember(terminal);
    terminal.resize(cols, 12);
    const start = terminal.buffer.active.baseY;
    await write(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(12)}\x1b[H${said.slice(-8).join('\r\n')}\r\n${box(cols)}`);
    const { lines: { length: dropped } } = dropStale(terminal, start, before) || { lines: [] };
    // Widened, the last screen fits the screen whole and the CLI clears it all.
    assert.equal(dropped > 0, cols === 45, `${cols}: ${dropped} rows dropped`);
    assert.equal(textAt(early), kept, 'a mark stays with its row');
    for (const text of said) {
      const flat = text.replace(/\s/g, '');
      assert.equal(all().split(flat).length - 1, 1, `${cols}: ${text}`);
    }
  }
  const rows = terminal.buffer.active.length;
  const start = terminal.buffer.active.baseY;
  const before = remember(terminal);
  await write('\x1b[H\x1b[JSomething else entirely is printed here, and has no copy above it.');
  assert.equal(dropStale(terminal, start, before), null);
  assert.equal(terminal.buffer.active.length, rows);
});

// A CLI in a window that a panel takes and gives back: it prints the last rows
// that fit its screen again at each change of width, from the first row down.
async function roundTrips(said, { times = 4, home = '\x1b[H' } = {}) {
  const terminal = new Terminal({ cols: 120, rows: 14, scrollback: 1000, allowProposedApi: true });
  const hold = createPanelHold({ terminal, regrid: createRegrid({ terminal }), send: () => {}, beforeTake: () => {}, onChange: () => {}, refit: () => {}, box: () => 'same', again: () => {} });
  const print = (data) => new Promise((resolve) => { const read = hold.wrote(data); terminal.write(data, () => { read(); resolve(); }); });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const box = (cols) => `${'─'.repeat(cols)}\r\n> \r\n${'─'.repeat(cols)}\r\n  ${cols} columns wide`;
  await print(`${said.join('\r\n')}\r\n${box(120)}`);
  for (let i = 0; i < times; i += 1) {
    for (const cols of [45, 120]) {
      if (cols === 45) hold.take({ id: i + 1, cols }); else hold.returned();
      await wait(20);
      if (home) await print(`${home}${'\x1b[2K\x1b[1B'.repeat(14)}${home}${said.slice(-10).join('\r\n')}\r\n${box(cols)}`);
      else await print('\x1b[14;3H');
      await wait(200);
    }
  }
  const rows = [];
  for (let y = 0; y < terminal.buffer.active.length; y += 1) rows.push(terminal.buffer.active.getLine(y).translateToString(true).trimEnd());
  return rows;
}

test('short rows are not left twice either, and one said twice is not lost', async () => {
  const numbers = Array.from({ length: 40 }, (_, i) => String(1001 + i));
  const same = Array.from({ length: 40 }, () => 'OK');
  const [once, ok, shell] = await Promise.all([
    roundTrips(numbers), roundTrips(same, { times: 1 }), roundTrips(same, { times: 1, home: '' }),
  ]);
  for (const number of numbers) assert.equal(once.filter((row) => row === number).length, 1, number);
  assert.equal(ok.filter((row) => row === 'OK').length, 40);
  assert.equal(shell.filter((row) => row === 'OK').length, 40, 'a shell prints nothing again');
});

// A shell, and a CLI under ConPTY, which prints the screen it holds before the
// CLI prints its own: with the old frame wrapped, and from a row further up.
async function shellTrips(lines, { conpty }) {
  const rows = 14;
  const wrap = (text, cols) => text.match(new RegExp(`.{1,${cols}}`, 'g')) || [''];
  return trips(rows, `${lines.join('\r\n')}\r\n$ `, async (cols, { print, clear }) => {
    if (!conpty) await print('\r\x1b[K$ ');
    else await print(clear + [...lines, '$ '].flatMap((line) => wrap(line, cols)).slice(-rows).join('\r\n'));
  });
}
async function conptyTrips(said, gap) {
  const rows = 20;
  const wrap = (text, cols) => text.match(new RegExp(`.{1,${cols}}`, 'g')) || [''];
  const frame = (cols) => ['─'.repeat(cols), '> ', '─'.repeat(cols), '  a status line'];
  let last = 120;
  return trips(rows, [...said, ...frame(120)].join('\r\n'), async (cols, { print, clear, wait }) => {
    const body = said.flatMap((line) => wrap(line, cols));
    await print(clear + [...body, ...frame(last).flatMap((line) => wrap(line, cols))].slice(-rows - 1).slice(0, rows).join('\r\n'));
    await wait(gap);
    await print(clear + [...body, ...frame(cols)].slice(-rows).join('\r\n'));
    last = cols;
  });
}
async function trips(rows, first, answer) {
  const terminal = new Terminal({ cols: 120, rows, scrollback: 1000, allowProposedApi: true });
  let id = 1;
  const hold = createPanelHold({ terminal, regrid: createRegrid({ terminal }), send: () => {}, beforeTake: () => {}, onChange: () => {}, refit: () => {}, box: () => 'same', again: () => { id += 1; hold.take({ id, cols: 45 }); } });
  const print = (data) => new Promise((resolve) => { const read = hold.wrote(data); terminal.write(data, () => { read(); resolve(); }); });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clear = `\x1b[H${'\x1b[2K\x1b[1B'.repeat(rows)}\x1b[H`;
  await print(first);
  for (let i = 0; i < 3; i += 1) {
    for (const cols of [45, 120]) {
      id += 1;
      if (cols === 45) hold.take({ id, cols }); else hold.returned();
      await wait(20);
      await answer(cols, { print, clear, wait });
      await wait(400);
    }
  }
  const out = [];
  for (let y = 0; y < terminal.buffer.active.length; y += 1) {
    const line = terminal.buffer.active.getLine(y);
    if (line.isWrapped) out[out.length - 1] += line.translateToString(true); else out.push(line.translateToString(true));
  }
  return out.map((row) => row.trimEnd());
}

// Paragraphs as a CLI lays them out: broken between words, by itself.
const layOut = (paragraphs, cols) => paragraphs.flatMap((text) => {
  const rows = [''];
  for (const word of text.split(' ')) {
    const last = rows[rows.length - 1];
    if (last && last.length + 1 + word.length > cols - 2) rows.push(word); else rows[rows.length - 1] = last ? `${last} ${word}` : word;
  }
  return [...rows.map((row) => `  ${row}`), ''];
});
const WORDS = 'some gardeners plant marigolds beside vegetables hoping to discourage pests and attract helpful insects though results vary with the climate and the soil'.split(' ');
const PARAGRAPHS = Array.from({ length: 24 }, (_, i) => `Item ${i + 1}: ${Array.from({ length: 24 + (i % 5) }, (_word, at) => WORDS[(i * 7 + at) % WORDS.length]).join(' ')}.`);

test('a screen that is printed again from inside an old row leaves no word twice', async () => {
  const flat = (rows) => rows.join('').replace(/\s/g, '');
  const said = flat(PARAGRAPHS);
  // One row more or less puts the top of the screen at another place in a paragraph.
  await Promise.all([13, 14, 15, 16].map(async (rows) => {
    const left = await trips(rows, layOut(PARAGRAPHS, 120).join('\r\n'), (cols, { print, clear }) => (
      print(clear + layOut(PARAGRAPHS, cols).slice(cols === 45 ? -3 * rows : -rows).join('\r\n'))));
    assert.equal(flat(left), said, `${rows} rows`);
  }));
});

test('what was taken out goes back as it was, the end of a cut row too', async () => {
  const terminal = new Terminal({ cols: 45, rows: 14, scrollback: 1000, allowProposedApi: true });
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
  const rows = () => Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true).trimEnd());
  await write(layOut(PARAGRAPHS, 45).join('\r\n'));
  const before = remember(terminal);
  terminal.resize(120, 14);
  const start = terminal.buffer.active.baseY;
  const again = layOut(PARAGRAPHS, 120);
  const from = again.findLastIndex((row, i) => i < again.length - 14 && again[i - 1] && row); // inside a paragraph
  await write(`\x1b[H\x1b[J${again.slice(from).join('\r\n')}`);
  const both = rows();
  const drop = dropStale(terminal, start, before);
  assert.ok(drop.cut, 'it begins inside a row');
  assert.ok(drop.lines.length);
  assert.notDeepEqual(rows(), both);
  putBack(terminal, start - drop.lines.length, [drop], before);
  assert.deepEqual(rows(), both);
});

const LOG_LINE = '2026-01-01 12:00:00 the worker waits for a job from the queue, and there is none so far';

test('output that repeats itself is not taken for a copy', async () => {
  const cases = [['OK', false], ['OK', true], [LOG_LINE, false], [LOG_LINE, true]];
  const left = await Promise.all(cases.map(([line, conpty]) => shellTrips(Array.from({ length: 40 }, () => line), { conpty })));
  cases.forEach(([line, conpty], i) => {
    const text = left[i].join('').replace(/\s/g, '');
    assert.equal(text.split(line.replace(/\s/g, '')).length - 1, 40, `${line}, ${conpty ? 'printed again' : 'left as it is'}`);
  });
});

test('a screen printed twice, from other rows, leaves no copy and loses nothing', async () => {
  const numbers = Array.from({ length: 50 }, (_, i) => String(1001 + i));
  const lines = Array.from({ length: 50 }, (_, i) => `Line ${i + 1} of the answer has a sentence of its own, long enough that a narrow terminal wraps it.`);
  const few = numbers.slice(0, 18); // the scrollback begins with what is on the screen
  const cases = [[numbers, 70], [numbers, 250], [lines, 70], [lines, 250], [few, 70], [few, 250]];
  const left = await Promise.all(cases.map(([said, gap]) => conptyTrips(said, gap)));
  cases.forEach(([said, gap], i) => {
    const text = left[i].join('').replace(/\s/g, '');
    for (const line of said) {
      const times = said === lines ? text.split(line.replace(/\s/g, '')).length - 1 : left[i].filter((row) => row === line).length;
      assert.equal(times, 1, `${line}, ${gap} ms apart`);
    }
  });
});

test('a banner drawn anew for each width goes with the old copy under it', async () => {
  const terminal = new Terminal({ cols: 120, rows: 14, scrollback: 1000, allowProposedApi: true });
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
  const banner = (cols) => (cols > 80 ? '▐▛███▛█  Some CLI v1.2\r\n▝▜█████  Model · Plan\r\n  ~/project' : '▐▛███▛█  Model\r\n▝▜█████  Plan\r\n  ~/project');
  const said = Array.from({ length: 6 }, (_, i) => `Line ${i + 1} of the answer has a sentence of its own, long enough that a narrow terminal wraps it.`);
  const screen = (cols) => `${banner(cols)}\r\n${said.join('\r\n')}\r\n> `;
  await write(`$ cli\r\n${screen(120)}`);
  for (const cols of [45, 120, 45, 120]) {
    const before = remember(terminal);
    terminal.resize(cols, 14);
    const start = terminal.buffer.active.baseY;
    await write(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(14)}\x1b[H${screen(cols)}`);
    dropStale(terminal, start, before);
    const rows = [];
    for (let y = 0; y < terminal.buffer.active.length; y += 1) rows.push(terminal.buffer.active.getLine(y).translateToString(true));
    assert.equal(rows.filter((row) => row.startsWith('▐▛███▛█')).length, 1, `${cols}: one banner`);
    for (let i = 1; i <= 6; i += 1) assert.equal(rows.filter((row) => row.startsWith(`Line ${i} of`)).length, 1, `${cols}: line ${i}`);
  }
});

test('the comments are back whatever changes the width right after the terminal is', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waiting = [{ comment: 'why this?', selectedText: 'a line' }];
  for (const cols of [[90], [90, 100], [120], []]) {
    const terminal = new Terminal({ cols: 120, rows: 14, scrollback: 1000, allowProposedApi: true });
    const accepted = [];
    const hold = createPanelHold({
      terminal, regrid: createRegrid({ terminal }), send: () => {}, beforeTake: () => waiting, accept: (list) => accepted.push(list),
      onChange: () => {}, refit: () => {}, box: () => 'same', again: () => {},
    });
    await new Promise((resolve) => terminal.write('a line\r\n> ', resolve));
    hold.take({ id: 1, cols: 45 });
    await wait(500);
    hold.returned();
    for (const width of cols) { await wait(60); terminal.resize(width, 14); }
    await wait(900);
    assert.deepEqual(accepted, [waiting], `${cols}`);
  }
});

test('a CLI slow to answer a change of width leaves no old copy either', async () => {
  const terminal = new Terminal({ cols: 120, rows: 12, scrollback: 1000, allowProposedApi: true });
  const copies = [];
  let id = 1;
  const hold = createPanelHold({
    terminal,
    regrid: createRegrid({ terminal }),
    send: (copy) => copies.push(copy),
    beforeTake: () => {},
    onChange: () => {},
    refit: () => {},
    box: () => 'same',
    again: () => { id += 1; hold.take({ id, cols: 45 }); },
  });
  const print = (data) => new Promise((resolve) => { const read = hold.wrote(data); terminal.write(data, () => { read(); resolve(); }); });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const said = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the answer has a sentence of its own, long enough that a narrow terminal wraps it.`);
  await print(said.slice(0, 27).join('\r\n'));
  hold.take({ id, cols: 45 });
  await wait(30);
  await print(`\r\n${said.slice(27).join('\r\n')}`); // before it knows of the width
  await wait(900);
  assert.equal(copies.length, 1, 'the panel does not wait for ever');
  await print(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(12)}\x1b[H${said.slice(-9).join('\r\n')}`);
  await wait(250);
  assert.equal(copies.length, 2, 'and has a new copy when the old rows are gone');
  const flat = copies[1].data.replace(/\x1b\[[0-9;?]*[A-Za-z]|\s/g, '');
  for (const text of said) assert.equal(flat.split(text.replace(/\s/g, '')).length - 1, 1, text);
  hold.returned();
  await wait(20);
  assert.equal(terminal.cols, 120);
});

// A window whose terminal changes width with no panel in it: beside a view, or
// with the window itself.
async function widths(said, cols, { read = null, screen = 14 } = {}) {
  const terminal = new Terminal({ cols: 120, rows: screen, scrollback: 1000, allowProposedApi: true });
  const told = [];
  const regrid = createRegrid({ terminal, moving: (done) => told.push(done), rowsMoved: () => told.push('rows') });
  const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await print(said.join('\r\n'));
  if (read !== null) terminal.scrollToLine(read);
  const rowRead = () => terminal.buffer.active.getLine(terminal.buffer.active.viewportY).translateToString(true);
  const was = rowRead();
  for (const width of cols) {
    terminal.resize(width, screen);
    await wait(20);
    const fits = said.slice(-Math.floor(screen / Math.ceil(said[0].length / width)));
    await print(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(screen)}\x1b[H${fits.join('\r\n')}`);
    await wait(120);
  }
  const flat = Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true)).join('');
  return { told, was, now: rowRead(), often: said.map((text) => flat.replace(/\s/g, '').split(text.replace(/\s/g, '')).length - 1), terminal };
}

test('output that says one thing over and over does not hold the window up', async () => {
  const terminal = new Terminal({ cols: 200, rows: 60, scrollback: 5000, allowProposedApi: true });
  const print = (data) => new Promise((resolve) => terminal.write(data, resolve));
  const row = '.'.repeat(195);
  await print(Array.from({ length: 1500 }, () => row).join('\r\n'));
  const before = remember(terminal);
  terminal.resize(90, 60);
  await print(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(60)}\x1b[H${Array.from({ length: 19 }, () => row).join('\r\n')}`);
  const began = performance.now();
  dropStale(terminal, terminal.buffer.active.baseY, before, true);
  assert.ok(performance.now() - began < 2000, `${Math.round(performance.now() - began)} ms`); // some 60 ms, and minutes without a limit
});

test('a change of width that is not the panel\'s leaves no old copy either', async () => {
  const said = Array.from({ length: 40 }, (_, i) => `Line ${String(i + 1).padStart(2, '0')} of the answer has a sentence of its own, that a narrow terminal wraps.`);
  const { often, told, terminal } = await widths(said, [45, 70, 120]);
  assert.deepEqual(often, said.map(() => 1));
  assert.deepEqual(told.slice(0, 3), [false, true, 'rows'], 'what is kept by a row hears of it before and after');
  assert.equal(terminal.buffer.active.viewportY, terminal.buffer.active.baseY);
  // What is read further up stays where it is.
  const short = said.map((text) => text.slice(0, 40));
  const up = await widths(short, [60], { read: 3 });
  assert.equal(up.now, up.was);
});

// Claude Code cuts a tool's command and output to a few rows of each width, and
// says how many lines it left out. It may print them again with what follows them.
test('an answer below tool output that is cut for each width is there once', async () => {
  const cut = (text, cols, most) => {
    const rows = text.match(new RegExp(`.{1,${cols - 5}}`, 'g'));
    return rows.length > most ? [...rows.slice(0, most - 1), `${rows[most - 1].slice(0, -2)}…`] : rows;
  };
  const tool = (command, lines, cols) => {
    const out = lines.flatMap((line) => cut(line, cols, 99));
    return [...cut(`⏺ Bash(${command})`, cols, 2), ...out.slice(0, 3).map((row, i) => `${i ? '    ' : '  ⎿ '}${row}`), `     … +${out.length - 3} lines (ctrl+o to expand)`, ''];
  };
  const early = Array.from({ length: 30 }, (_, i) => `Earlier line ${i + 1}`);
  const items = Array.from({ length: 45 }, (_, i) => `  ${i + 1}. item ${i + 1}, a remark`);
  const screenOf = (cols) => [
    '❯ Make the first paragraph of docs/plan.md shorter.', '',
    ...tool('git log --stat -3 -- docs/plan.md docs/setup.md docs/dev/development.md && git status --short', Array.from({ length: 18 }, (_, i) => `commit ${i} with a subject that is long enough to be wrapped by a terminal that is narrow`), cols),
    ...tool('sed -n 1,40p docs/plan.md', Array.from({ length: 9 }, (_, i) => `the line ${i} of the plan has some words in it, more than a narrow one has room for`), cols),
    '⏺ It is shorter now.', '', '❯ Write a list of 45 lines.', '', ...items, '',
    '─'.repeat(cols), '❯', '─'.repeat(cols), '  plan mode on',
  ];
  for (const [wide, narrow] of [[150, 60], [110, 45], [60, 150]]) {
    const rows = 50;
    const terminal = new Terminal({ cols: wide, rows, scrollback: 1000, allowProposedApi: true });
    const regrid = createRegrid({ terminal });
    const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await print([...early, ...screenOf(wide)].join('\r\n'));
    for (const cols of [narrow, wide, narrow]) {
      terminal.resize(cols, rows);
      await wait(20);
      await print(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(rows)}\x1b[H${screenOf(cols).join('\r\n')}`);
      await wait(200);
      const said = Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true));
      const often = (text) => said.filter((row) => row === text).length;
      assert.deepEqual([...early, ...items].filter((text) => often(text) !== 1), [], `${wide} to ${cols}`);
      assert.equal(said.filter((row) => row.includes('ctrl+o to expand')).length, 2, `the tools' output is there once at ${cols}`);
    }
  }
});

// Recorded on Windows (#58). In the first the screen began inside such a block, so
// the old copy ends in rows that the new one leaves out. In the others the output
// is of long rows, which are many once the terminal has wrapped them. The third one
// has turns twice from before, and in the old copy some rows of another width. In
// the fourth ConPTY and the CLI had both printed the screen before the first look.
test('an old copy that parts from the new one in cut tool output goes too', async () => {
  await Promise.all(require('./fixtures/tool-output-cut.json').map(async ({ size, cursor, rows, events }) => {
    const terminal = new Terminal({ cols: size[0], rows: size[1], scrollback: 1000, allowProposedApi: true });
    const regrid = createRegrid({ terminal });
    const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
    const messages = () => Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true))
      .map((row) => (row.match(/^❯ (My \w+ on|Step \d+)/) || [])[1]).filter(Boolean);
    await print(rows.map(([text], i) => (i && !rows[i][1] ? '\r\n' : '') + text).join('') + `\x1b[${cursor[0] + 1};${cursor[1] + 1}H`);
    const before = messages();
    assert.ok(before.length >= 3);
    const began = Date.now();
    for (const { ms, type, to, data } of events) {
      await new Promise((resolve) => setTimeout(resolve, began + ms - Date.now()));
      if (type === 'resize') terminal.resize(...to); else await print(data);
    }
    assert.deepEqual(messages(), before, `${size.join(' by ')}, then ${events[0].to.join(' by ')}`);
  }));
});

// Claude Code 2.1.358 with four turns that ran two or three commands each. In the first
// recording a few rows of an overlap were left for the wide terminal, and kept the
// next copy in; in the second a later row of the screen was like one in another
// message, which was cut short; in the third, with output of long rows, the end of a
// block was left below the whole of it, laid out for the other width; in the fourth the
// old copy ended with a few words that the screen also began with, and those were taken
// for the whole of it.
test('turns with tool output are there once, at one width after another', async () => {
  await Promise.all(require('./fixtures/tool-output-widths.json').map(async ({ size, cursor, rows, steps }) => {
    const terminal = new Terminal({ cols: size[0], rows: size[1], scrollback: 1000, allowProposedApi: true });
    const regrid = createRegrid({ terminal });
    const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
    const said = () => {
      const all = Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true));
      return [1, 2, 3, 4].map((n) => [`❯ ASK${n}:`, `⏺ DONE${n}`].map((text) => all.filter((row) => row.startsWith(text)).length).join());
    };
    await print(rows.map(([text, wrapped], i) => (i && !wrapped ? '\r\n' : '') + text).join('') + `\x1b[${cursor[0] + 1};${cursor[1] + 1}H`);
    for (const { to, events } of steps) {
      const began = Date.now();
      terminal.resize(...to);
      for (const [ms, data] of events) {
        await new Promise((resolve) => setTimeout(resolve, began + ms - Date.now()));
        await print(data);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.deepEqual(said(), ['1,1', '1,1', '1,1', '1,1'], `${size.join(' by ')}, then ${to.join(' by ')}`);
    }
  }));
});

// A CLI that breaks its lines between words, as Claude Code does, and prints more of them
// again for a narrow terminal than the screen holds (measured with 2.1.358: some 200 rows
// at 42 columns for a screen of 36).
function cliAt(first, { rows = 20, again = 200, told = [] } = {}) {
  const terminal = new Terminal({ cols: first, rows, scrollback: 3000, allowProposedApi: true });
  const regrid = createRegrid({ terminal, moving: (done) => told.push(done), rowsMoved: () => told.push('rows') });
  const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = (cols) => ['─'.repeat(cols), '❯ ', '─'.repeat(cols), '  manual mode on'];
  const rowsNow = () => Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true).trimEnd());
  // said(cols): all it has said, as rows of that width.
  const start = (said) => print([...said(first), ...frame(first)].join('\r\n'));
  const say = (more) => print(`\x1b[3A\r\x1b[J${[...more, ...frame(terminal.cols)].join('\r\n')}`);
  const width = async (cols, said, { answers = true } = {}) => {
    const isWider = cols > terminal.cols;
    terminal.resize(cols, rows);
    await wait(20);
    if (answers) await print(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(rows)}\x1b[H${[...said(cols), ...frame(cols)].slice(-(isWider ? rows : again)).join('\r\n')}`);
    await wait(280);
  };
  return { terminal, start, say, width, rowsNow, told };
}
const untilFrame = (rows) => rows.slice(0, rows.findIndex((row) => row.startsWith('───')));

test('what was said for a wide terminal is laid out for it again when it is that wide', async () => {
  const said = (cols) => layOut(PARAGRAPHS, cols);
  // At several heights, since the CLI's screen begins at another row in each: a blank one, or
  // inside a paragraph.
  await Promise.all([18, 19, 20, 21].map(async (rows) => {
    const cli = cliAt(120, { rows, again: 100 });
    await cli.start(said);
    const { active } = cli.terminal.buffer;
    const mark = cli.terminal.registerMarker(1 - active.baseY - active.cursorY);
    const was = cli.rowsNow();
    for (const widths of [[42, 120], [42, 120], [42, 46, 120], [42, 100, 120]]) {
      for (const cols of widths) await cli.width(cols, said);
      assert.deepEqual(cli.rowsNow(), was, `${rows} rows, by ${widths.join(', ')}`);
    }
    assert.equal(mark.line, 1, 'a mark on a row that was let be stays');
    assert.equal(active.viewportY, active.baseY);
  }));
});

test('what was said in between stays, once, below the rows that are back', async () => {
  const early = PARAGRAPHS.slice(0, 16);
  const late = PARAGRAPHS.slice(16);
  const cli = cliAt(120);
  await cli.start((cols) => layOut(early, cols));
  await cli.width(42, (cols) => layOut(early, cols));
  await cli.say(layOut(late, 42));
  await cli.width(120, (cols) => layOut(PARAGRAPHS, cols));
  const rows = untilFrame(cli.rowsNow());
  const wide = layOut(early, 120);
  assert.deepEqual(rows.slice(0, wide.length), wide, 'the earlier text is as it was');
  const all = rows.join('').replace(/\s/g, '');
  for (const text of PARAGRAPHS) assert.equal(all.split(text.replace(/\s/g, '')).length - 1, 1, text);
});

test('the rows are back past tool output that is cut for each width', async () => {
  const cut = (text, cols) => { const rows = text.match(new RegExp(`.{1,${cols - 5}}`, 'g')); return rows.length > 2 ? [rows[0], `${rows[1].slice(0, -2)}…`] : rows; };
  const tool = (n, cols) => [...cut(`⏺ Bash(git log --stat -${n} -- docs/plan.md docs/setup.md docs/dev/development.md docs/dev/install.md && git status --short)`, cols), '  ⎿  Done', ''];
  const said = (cols) => PARAGRAPHS.flatMap((text, i) => [...layOut([text], cols), ...(i % 5 === 2 ? tool(i, cols) : [])]);
  const cli = cliAt(120);
  await cli.start(said);
  const was = cli.rowsNow();
  await cli.width(42, said);
  await cli.width(120, said);
  assert.deepEqual(cli.rowsNow(), was);
});

test('text above a line that is said again and again is not taken for the old prompt box', async () => {
  // Commands that end alike, whole in a wide terminal and cut in a narrow one, with an
  // answer of a line between them.
  const tool = (n, cols) => {
    const rows = `⏺ Bash(node scripts/build-${n}.js ${'x'.repeat(200)}`.slice(0, 117).concat('git status --short -- docs src test)').match(new RegExp(`.{1,${cols - 3}}`, 'g'));
    return [...(rows.length > 2 ? [rows[0], `      ${rows[1].slice(0, -7)}…`] : [rows[0], `      ${rows[1]}`]), '  ⎿  Done', ''];
  };
  const lines = PARAGRAPHS.map((text) => `${text.split(' ').slice(0, 14).join(' ')}.`);
  const said = (cols) => lines.flatMap((text, i) => [...layOut([text], cols), ...(i % 3 ? [] : tool(i, cols))]);
  const flat = (rows) => rows.join('').replace(/\s/g, '');
  await Promise.all(Array.from({ length: 16 }, async (_, i) => {
    const cli = cliAt(120, { rows: 12 + i });
    await cli.start(said);
    for (const cols of [42, 120]) {
      await cli.width(cols, said);
      const all = flat(cli.rowsNow());
      assert.deepEqual(lines.filter((text) => !all.includes(flat([text]))), [], `lost with ${12 + i} rows at ${cols} columns`);
    }
  }));
});

test('rows are put back only for the same text, and for whoever has a mark on them', async () => {
  const said = (cols) => layOut(PARAGRAPHS, cols);
  const flat = (rows) => rows.join('').replace(/[\s─]/g, '');
  // Another conversation came up while it was narrow.
  const others = PARAGRAPHS.map((text) => text.replace('Item', 'Other').split(' ').reverse().join(' '));
  const other = cliAt(120);
  await other.start(said);
  await other.width(42, said);
  await other.say(layOut(others, 42));
  const before = flat(other.rowsNow());
  await other.width(120, said, { answers: false });
  assert.equal(flat(other.rowsNow()), before, 'nothing is lost or said twice');
  // What is kept by a row hears of it before and after.
  const told = [];
  const cli = cliAt(120, { told });
  await cli.start(said);
  await cli.width(42, said);
  told.length = 0;
  await cli.width(120, said, { answers: false });
  assert.deepEqual(told.slice(0, 3), [false, true, 'rows']);
  // The scrollback was cleared: there is nothing to put back.
  const cleared = cliAt(120);
  await cleared.start(said);
  await cleared.width(42, said);
  cleared.terminal.clear();
  const left = flat(cleared.rowsNow());
  await cleared.width(120, said, { answers: false });
  assert.equal(flat(cleared.rowsNow()), left);
});

test('what is read further up is still in sight when the rows are back', async () => {
  const said = (cols) => layOut(PARAGRAPHS, cols);
  const cli = cliAt(120);
  await cli.start(said);
  await cli.width(42, said);
  const { active } = cli.terminal.buffer;
  const row = cli.rowsNow().findIndex((text) => text.startsWith('  Item 12:'));
  cli.terminal.scrollToLine(row);
  await cli.width(120, said);
  assert.match(active.getLine(active.viewportY).translateToString(true), /^ {2}Item 12:/);
});

// Claude Code 2.1.358 with three tables in an answer: grids at 165 and 100 columns, and
// at 80 with their cells broken elsewhere; lists at 42 and 36, but for one that fits.
test('an answer with tables is there once, and laid out as before when it is that wide again', async () => {
  await Promise.all(require('./fixtures/table-widths.json').map(async ({ size, cursor, rows, steps }) => {
    const terminal = new Terminal({ cols: size[0], rows: size[1], scrollback: 2000, allowProposedApi: true });
    const regrid = createRegrid({ terminal });
    const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
    const said = () => Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true).trimEnd());
    const answer = () => { const all = said(); return all.slice(0, all.findIndex((row) => row.includes('Item 34:')) + 1); };
    await print(rows.map(([text, wrapped], i) => (i && !wrapped ? '\r\n' : '') + text).join('') + `\x1b[${cursor[0] + 1};${cursor[1] + 1}H`);
    const was = answer();
    for (const { to, events } of steps) {
      const began = Date.now();
      terminal.resize(...to);
      for (const [ms, data] of events) {
        await new Promise((resolve) => setTimeout(resolve, began + ms - Date.now()));
        await print(data);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      const all = said().join('\n');
      for (const text of [...Array.from({ length: 34 }, (_, i) => `Item ${String(i + 1).padStart(2, '0')}:`), 'Trowel', 'Overwatering', 'Powdery', 'src/theme.js:12']) {
        assert.equal(all.split(text).length - 1, 1, `${text} at ${to[0]} columns, from ${size[0]}`);
      }
      if (to[0] === size[0]) assert.deepEqual(answer(), was, `${to[0]} columns again`);
    }
  }));
});

// Each cell has a word of its own, and each column.
function drawTable(n, cols) {
  const names = ['a', 'b', 'c'].map((name) => `T${n}${name}.`);
  const rows = Array.from({ length: 4 }, (_, r) => names.map((_name, c) => (r === 1 && c === 2 ? '' : `s${n}${r}${c}. ${PARAGRAPHS[n + r].split(' ').slice(2, 4 + c * (3 + r)).join(' ')} e${n}${r}${c}.`)));
  const words = [...names, ...rows.flat().flatMap((cell) => (cell ? [cell.split(' ')[0], cell.split(' ').pop()] : []))];
  const break_ = (text, width) => layOut([text], width + 2).slice(0, -1).map((row) => row.slice(2));
  if (cols < 60) return { words, rows: [...rows.flatMap((cells, r) => [...(r ? [`  ${'─'.repeat(cols - 4)}`] : []), ...cells.flatMap((cell, c) => break_(`${names[c]}: ${cell}`.trim(), cols - 6).map((row, i) => `${i ? '    ' : '  '}${row}`))]), ''] };
  const widths = [12, 30, cols - 60];
  const line = (left, mid, right) => `  ${left}${widths.map((width) => '─'.repeat(width + 2)).join(mid)}${right}`;
  const draw = (cells) => {
    const parts = cells.map((cell, c) => break_(cell, widths[c]));
    const height = Math.max(...parts.map((part) => part.length));
    return Array.from({ length: height }, (_, y) => `  │${parts.map((part, c) => ` ${(part[y - Math.floor((height - part.length) / 2)] || '').padEnd(widths[c])} `).join('│')}│`);
  };
  return { words, rows: [line('┌', '┬', '┐'), ...draw(names), ...rows.flatMap((cells) => [line('├', '┼', '┤'), ...draw(cells)]), line('└', '┴', '┘'), ''] };
}

// How often each word of the tables and each paragraph is there, over the rows the
// terminal wrapped. Gives those that are gone, and those that are there twice where
// they should not be: a list says a name for each row of its table, and where the
// screen begins inside a row of a table, that row stays whole above it.
function wrongWords({ terminal, rowsNow }, words) {
  const { active } = terminal.buffer;
  const all = rowsNow().map((row, y) => (active.getLine(y).isWrapped ? '' : '\n') + row).join('');
  const times = (word) => all.split(word).length - 1;
  const again = words.filter((word) => !(word.startsWith('T') && terminal.cols < 60) && times(word) > 1);
  const isOneRow = new Set(again.map((word) => word.slice(1, -2))).size < 2;
  return { lost: words.filter((word) => !times(word)), twice: isOneRow && terminal.cols < 60 ? [] : again };
}
const hasTable = (i) => i % 3 === 2 && i < 20;
const withTables = (cols, from = 0, to = PARAGRAPHS.length) => PARAGRAPHS.slice(from, to).flatMap((text, k) => [...layOut([text], cols), ...(hasTable(from + k) ? drawTable(from + k, cols).rows : [])]);
const wordsWithTables = PARAGRAPHS.flatMap((_text, i) => (hasTable(i) ? drawTable(i, 120).words : [`Item ${i + 1}:`]));

test('no cell and no name of a table is lost or said twice, wherever the screen begins', async () => {
  // By its height for the wide print, and by how many rows are printed for the narrow one.
  await Promise.all(Array.from({ length: 48 }, async (_, i) => {
    const [rows, again] = [12 + i, 41 + ((i * 47) % 163)];
    const cli = cliAt(120, { rows, again });
    await cli.start(withTables);
    const was = cli.rowsNow();
    for (const cols of [42, 120, 46, 120]) {
      await cli.width(cols, withTables);
      assert.deepEqual(wrongWords(cli, wordsWithTables), { lost: [], twice: [] }, `${rows} rows, ${cols} columns, ${again} again`);
    }
    assert.deepEqual(cli.rowsNow(), was, `${rows} rows, ${again} again`);
  }));
});

test('a table said for a narrow terminal is there once too, as wide as it is printed', async () => {
  await Promise.all(Array.from({ length: 30 }, async (_, i) => {
    const early = 9 + (i % 3);
    const cli = cliAt(120, { rows: 16 + i });
    await cli.start((cols) => withTables(cols, 0, early));
    await cli.width(42, (cols) => withTables(cols, 0, early));
    await cli.say(withTables(42, early));
    for (const cols of [120, 42, 120, 46, 120]) {
      await cli.width(cols, withTables);
      const { lost, twice } = wrongWords(cli, wordsWithTables);
      // Part of a table may be a list and the rest of it a grid: its names are in both.
      const isWrong = twice.filter((word) => !word.startsWith('T'));
      assert.deepEqual(lost, [], `${16 + i} rows, ${cols} columns`);
      assert.ok(new Set(isWrong.map((word) => word.slice(1, -2))).size < 2, `${16 + i} rows, ${cols} columns: ${isWrong.join(' ')}`);
    }
  }));
});

// The CLI goes on printing after a change of width, lines with words in common with
// some further up, as a log has. An old copy went on being looked for among them.
// Which lines meet is a matter of timing, so it prints at several speeds.
test('nothing is taken out for lines that come after the screen was printed again', () => Promise.all([17, 20, 23, 25, 25, 28, 31, 35].map(async (everyMs) => {
  const terminal = new Terminal({ cols: 165, rows: 34, scrollback: 1000, allowProposedApi: true });
  const regrid = createRegrid({ terminal });
  const stdout = Object.assign(new EventEmitter(), {
    columns: 165, rows: 34, write: (data) => terminal.write(data, () => regrid.heard()),
  });
  const stdin = Object.assign(new EventEmitter(), { setRawMode() {}, setEncoding() {} });
  let printing = null;
  const cli = fs.readFileSync(path.join(__dirname, 'fixtures', 'inline-cli.js'), 'utf8');
  new Function('require', 'process', 'setInterval', cli)(require, { argv: ['', '', '', everyMs], stdout, stdin }, (print, ms) => { printing = setInterval(print, ms); });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const width = (cols) => { terminal.resize(cols, 34); stdout.columns = cols; stdout.emit('resize'); };
  await wait(1500);
  for (let i = 0; i < 6; i += 1) {
    width(46);
    await wait(500 + 37 * i);
    width(165);
    await wait(170 + 23 * i);
  }
  clearInterval(printing);
  await wait(300);
  const seen = Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true))
    .map((row) => (row.match(/^L(\d{5})/) || [])[1]).filter(Boolean).map(Number);
  assert.deepEqual(seen, seen.map((_, i) => i + 1), `a line every ${everyMs} ms`);
  assert.ok(seen.length > 100);
})));

// The same CLI under ConPTY. Told of a new width, the host prints the screen it has,
// from another row and over rows that are in no other place, and the CLI goes on for
// the old width until it hears of it (#64). A second terminal reads the same and has
// nothing taken out: what is not in that one was never there to lose.
test('a CLI that goes on printing under ConPTY has each line once', () => Promise.all([[25, 10, 30], [25, 20, 40], [33, 15, 55]].map(async ([everyMs, hostMs, cliMs]) => {
  const rows = 30;
  const [terminal, raw, host] = [2000, 4000, 0].map((scrollback) => new Terminal({ cols: 119, rows, scrollback, allowProposedApi: true }));
  const regrid = createRegrid({ terminal });
  const print = (data) => { raw.write(data); terminal.write(data, () => regrid.heard()); };
  let holds = false; // what comes is on the screen the host is about to print
  const stdout = Object.assign(new EventEmitter(), { columns: 119, rows, write: (data) => { host.write(data); if (!holds) print(data); } });
  const stdin = Object.assign(new EventEmitter(), { setRawMode() {}, setEncoding() {} });
  let printing = null;
  const cli = fs.readFileSync(path.join(__dirname, 'fixtures', 'inline-cli.js'), 'utf8');
  new Function('require', 'process', 'setInterval', cli)(require, { argv: ['', '', '', everyMs], stdout, stdin }, (again, ms) => { printing = setInterval(again, ms); });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const hostScreen = (cols) => {
    const { active } = host.buffer;
    const lines = Array.from({ length: rows }, (_, y) => active.getLine(active.baseY + y));
    const said = lines.map((line, y) => {
      const text = line.translateToString(true);
      const goesOn = y + 1 === rows || lines[y + 1].isWrapped;
      return `${text}${text.length < cols ? '\x1b[K' : ''}${goesOn ? '' : '\r\n'}`;
    });
    return `\x1b[?25l\x1b[H${said.join('')}\x1b[${active.cursorY + 1};${active.cursorX + 1}H\x1b[?25h`;
  };
  const width = async (cols, stays) => {
    for (const one of [terminal, raw, host]) one.resize(cols, rows);
    holds = true;
    await wait(hostMs);
    await new Promise((resolve) => host.write('', resolve));
    print(hostScreen(cols));
    holds = false;
    await wait(cliMs);
    stdout.columns = cols;
    stdout.emit('resize');
    await wait(stays);
  };
  await wait(1200);
  for (let i = 0; i < 5; i += 1) {
    await width(47, 400 + 37 * i);
    await width(119, 260 + 23 * i);
  }
  clearInterval(printing);
  await wait(400);
  const linesOf = ({ buffer: { active } }) => Array.from({ length: active.length }, (_, y) => active.getLine(y).translateToString(true))
    .map((row) => (row.match(/^L(\d{5})/) || [])[1]).filter(Boolean);
  assert.deepEqual(linesOf(terminal), [...new Set(linesOf(raw))].sort(), `a line every ${everyMs} ms`);
})));

// On a busy machine a print comes in parts. What is there of it by the first look
// may say little but a phrase that is all over the conversation, and be found there.
test('a screen that comes in parts is compared once it is whole', () => Promise.all([[24, 400], [28, 700], [32, 1000], [46, 1000], [50, 1400]].map(async ([rows, part]) => {
  const phrase = 'wide row of words '.repeat(7).trim();
  const turn = (k) => [
    `> ASK${k}: run seq -f "%g ${phrase}" 9 ; seq -s " delta " 6${k} . Then say only DONE${k}.`, '',
    `* Bash(seq -f "%g ${phrase}" 9)`, ...[1, 2, 3].map((n) => `     ${n} ${phrase}`), '     … +6 lines (ctrl+o to expand)', '',
    `* DONE${k}`, '', `* Worked for ${k}s`, '',
  ];
  const said = [1, 2, 3, 4].flatMap(turn);
  const all = (cols) => [...said.flatMap((line) => (line ? layOut([line], cols).slice(0, -1) : [''])), '─'.repeat(cols), '> ', '─'.repeat(cols), '  ? for shortcuts'];
  const terminal = new Terminal({ cols: 175, rows, scrollback: 1000, allowProposedApi: true });
  const regrid = createRegrid({ terminal });
  const print = (data) => new Promise((resolve) => terminal.write(data, () => { regrid.heard(); resolve(); }));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await print(all(175).join('\r\n'));
  for (const cols of [47, 175, 47, 175]) {
    terminal.resize(cols, rows);
    const again = all(cols).slice(cols === 47 ? -2 * rows : -rows).join('\r\n'); // from inside a turn
    const text = `\x1b[?25l\x1b[H${'\x1b[2K\x1b[1B'.repeat(rows)}\x1b[H${again}\x1b[?25h`;
    await wait(30);
    await print(text.slice(0, rows * 8 + 12 + part));
    await wait(90);
    await print(text.slice(rows * 8 + 12 + part));
    await wait(350);
    const left = Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true));
    for (let k = 1; k <= 4; k += 1) {
      assert.equal(left.filter((row) => row.startsWith(`  > ASK${k}`)).length, 1, `ASK${k} at ${cols}, ${rows} rows`);
      assert.equal(left.filter((row) => row === `  * DONE${k}`).length, 1, `DONE${k} at ${cols}, ${rows} rows`);
    }
  }
})));

// Recorded on Windows (#64): ConPTY printed the screen from L00266 on, and then the
// CLI from L00257, so the old copy says L00266 to L00270 twice, below its own end.
test('what is left of a print that began further down than the next goes too', async () => {
  const { size, cursor, rows, events } = require('./fixtures/conpty-log.json');
  const [terminal, raw] = [0, 1].map(() => new Terminal({ cols: size[0], rows: size[1], scrollback: 1000, allowProposedApi: true }));
  const regrid = createRegrid({ terminal });
  const read = (data) => Promise.all([raw, terminal].map((one) => new Promise((resolve) => one.write(data, resolve))));
  await read(`${rows.map(([text, wrapped], i) => (i && !wrapped ? '\r\n' : '') + text).join('')}\x1b[${cursor[0] + 1};${cursor[1] + 1}H`);
  const from = Date.now();
  for (const { ms, type, data, to } of events) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, from + ms - Date.now())));
    if (type === 'resize') for (const one of [raw, terminal]) one.resize(...to);
    else { await read(data); regrid.heard(); }
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  const linesOf = ({ buffer: { active } }) => Array.from({ length: active.length }, (_, y) => active.getLine(y).translateToString(true))
    .map((row) => (row.match(/^L(\d{5})/) || [])[1]).filter(Boolean);
  assert.deepEqual(linesOf(terminal), [...new Set(linesOf(raw))].sort());
});

// Its screen begins with the end of a long line, which every fifth one has. Those
// further up were taken for the first row of a banner, with all down to the screen.
test('a row of a log that begins like the screen is not taken for a banner', async () => {
  const cols = 38;
  const log = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `L${from + i} ${(from + i) % 5 ? 'short' : 'a longer line that wraps in a narrow terminal and fits in a wide one, as an answer does'}`);
  const rowsAbove = 15 + 3 * 2 + 2; // to the last of the three rows of line 115
  const rows = 41 + 9 * 2 - rowsAbove;
  const terminal = new Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
  await write(log(100, 140).join('\r\n'));
  const { baseY } = terminal.buffer.active;
  assert.equal(baseY, rowsAbove);
  const before = remember(terminal);
  const first = terminal.buffer.active.getLine(baseY).translateToString(true);
  await write(`\x1b[H\x1b[J${[first, ...log(116, 155)].join('\r\n')}`); // and more below since
  dropStale(terminal, baseY, before, true);
  const left = Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true))
    .map((row) => (row.match(/^L(\d{3})/) || [])[1]).filter(Boolean).map(Number);
  assert.deepEqual(left, Array.from({ length: 56 }, (_, i) => 100 + i));
});

test('the helper is started from any folder name, and for this extension only', () => {
  assert.match(launcher({ platform: 'darwin', electron: "/A b/it's", script: '/s' }), /exec '\/A b\/it'\\''s' '\/s'\n$/);
  const { key } = require('../src/chrome-panel/manifest.json');
  assert.equal(extensionId(key), 'jhghhhdhdffnfmbadcmfjdkcbglmjnko');
});

test('a link goes to the page it is in, however deep it leads', () => {
  const same = [
    ['https://gerrit.example.com/c/platform/build/+/123456', 'https://gerrit.example.com/c/platform/build/+/123456/7/src/Foo.java#42', 'https://gerrit.example.com/123456', 'https://gerrit.example.com/c/123456/', 'https://gerrit.example.com/#/c/123456/'],
    ['https://example.com/gerrit/c/tools/+/9', 'https://example.com/gerrit/9'],
    ['https://github.com/o/r/pull/12', 'https://github.com/o/r/pull/12/files', 'https://github.com/o/r/pull/12#issuecomment-5'],
    ['https://gitlab.com/g/p/-/merge_requests/3', 'https://gitlab.com/g/p/-/merge_requests/3/diffs?x=1'],
    ['https://example.com/a', 'https://example.com/a/', 'https://example.com/a#part'],
  ];
  const keys = same.map((links) => links.map((link) => pageOf(link).key));
  for (const group of keys) assert.equal(new Set(group).size, 1, group.join(' '));
  assert.equal(new Set(keys.map(([key]) => key)).size, same.length);
  assert.notEqual(pageOf('https://github.com/o/r/pull/12').key, pageOf('https://github.com/o/r/pull/123').key);
  assert.notEqual(pageOf('https://example.com/a?id=1').key, pageOf('https://example.com/a?id=2').key);
  for (const other of ['chrome://newtab/', 'javascript:alert(1)', 'file:///tmp/a', '', undefined]) assert.equal(pageOf(other), null);
});

test('a page open in a tab is shown where the reader left it', () => {
  const tabs = [
    { id: 1, url: 'https://github.com/o/r/pull/12/files', lastAccessed: 5 },
    { id: 2, url: 'https://github.com/o/r/pull/12', lastAccessed: 9 },
    { id: 3, url: 'https://github.com/o/r/pull/7' },
    { id: 4, active: true },
  ];
  assert.deepEqual(tabFor('https://github.com/o/r/pull/12', tabs), { id: 2, url: null });
  assert.deepEqual(tabFor('https://github.com/o/r/pull/7/files', tabs), { id: 3, url: 'https://github.com/o/r/pull/7/files' });
  assert.equal(tabFor('https://github.com/o/r/pull/8', tabs), null);
  tabs[0].active = true;
  assert.deepEqual(tabFor('https://github.com/o/r/pull/12/files', tabs), { id: 1, url: null });
});

test('the copy has the addresses of its links', async () => {
  const { SerializeAddon } = require('@xterm/addon-serialize');
  const make = () => new Terminal({ cols: 45, rows: 6, scrollback: 100, allowProposedApi: true });
  const write = (terminal, data) => new Promise((resolve) => terminal.write(data, resolve));
  const from = make();
  const uri = 'https://gerrit.example.com/c/platform/build/+/123456/7/src/Foo.java#42';
  const mark = (text) => `\x1b]8;id=a;${uri}\x07${text}\x1b]8;;\x07`;
  await write(from, `Posted 漢字:\r\n  ${mark('https://gerrit.example.com/c/platform/build')}\r\n  ${mark('/+/123456/7/src/Foo.java#42')} for you.\r\n`);
  await write(from, `${mark('gone')}\rover\r\n${'more\r\n'.repeat(8)}\x1b[4munderlined\x1b[0m ${mark('last')}`);
  const serializer = new SerializeAddon();
  from.loadAddon(serializer);
  const to = make();
  await write(to, serializer.serialize({ scrollback: 100 }));
  putLinks(to, linksIn(from, 100));
  const linked = (terminal) => {
    const rows = [];
    for (let y = 0; y < terminal.buffer.active.length; y += 1) {
      const line = terminal.buffer.active.getLine(y);
      let text = '';
      for (let x = 0; x < 45; x += 1) {
        const cell = line.getCell(x);
        const data = cell.hasExtendedAttrs() && terminal._core._oscLinkService.getLinkData(cell.extended.urlId);
        if (data) { assert.equal(data.uri, uri); text += cell.getChars(); }
      }
      if (text) rows.push([y, text]);
    }
    return rows;
  };
  assert.deepEqual(linked(to), [[1, 'https://gerrit.example.com/c/platform/build'], [2, '/+/123456/7/src/Foo.java#42'], [12, 'last']]);
  assert.deepEqual(linked(to), linked(from));
});

test('a place in the panel is found in the window, which has more above and may be ahead', async () => {
  const make = async (scrollback, lines) => {
    const terminal = new Terminal({ cols: 30, rows: 4, scrollback, allowProposedApi: true });
    await new Promise((done) => terminal.write(lines.join('\r\n'), done));
    return terminal;
  };
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const window = await make(1000, lines);
  const panel = await make(6, lines);
  const rowIn = (terminal, text) => {
    for (let row = 0; row < terminal.buffer.active.length; row += 1) if (terminal.buffer.active.getLine(row).translateToString(true) === text) return row;
    return null;
  };
  const spot = spotAt(panel, rowIn(panel, 'line 33'), 3);
  assert.equal(rowOfSpot(window, spot), 33);
  // Output the panel holds back while its user reads.
  await new Promise((done) => window.write('\r\nmore\r\nline 33 no\r\nmore', done));
  assert.equal(rowOfSpot(window, spot), 33);
  assert.equal(rowOfSpot(window, { ...spot, text: 'gone' }), null);
  for (const wrong of [null, {}, { ...spot, up: -1 }, { ...spot, col: '3' }, { ...spot, text: '' }, { ...spot, up: 9e9 }]) assert.equal(rowOfSpot(window, wrong), null);
});

test('a link is found from any row it is on', async () => {
  const terminal = new Terminal({ cols: 30, rows: 8, scrollback: 50, allowProposedApi: true });
  const uri = 'https://example.com/a/marked/one';
  const mark = (text, id = 1, to = uri) => `\x1b]8;id=${id};${to}\x07${text}\x1b]8;;\x07`;
  await new Promise((resolve) => terminal.write([
    `漢字 ${mark('https://example.com/a')}`, `  ${mark('/marked/one')} there`,
    'go https://example.com/plain/that/wraps. End', `${mark('file', 2, 'file:///etc/passwd')} ${mark('mail', 3, 'mailto:a@example.com')}`,
  ].join('\r\n'), resolve));
  const marked = { uri, cells: [{ row: 0, from: 5, to: 26 }, { row: 1, from: 2, to: 13 }] };
  assert.deepEqual(linkAt(terminal, 0, 5), marked);
  assert.deepEqual(linkAt(terminal, 1, 12), marked);
  assert.equal(linkAt(terminal, 0, 4), null);
  assert.equal(linkAt(terminal, 1, 13), null);
  const plain = { uri: 'https://example.com/plain/that/wraps', cells: [{ row: 2, from: 3, to: 30 }, { row: 3, from: 0, to: 9 }] };
  assert.deepEqual(linkAt(terminal, 2, 3), plain);
  assert.deepEqual(linkAt(terminal, 3, 8), plain);
  assert.equal(linkAt(terminal, 3, 9), null, 'the full stop after it');
  assert.equal(linkAt(terminal, 4, 1), null, 'a web page only');
  assert.equal(linkAt(terminal, 4, 6), null);
});

test('a link marked row by row, and drawn again in part, is one link', async () => {
  const uri = 'https://example.com/search/results?query=terminal&tab=comments&page=12#result-44';
  const mark = (text, to = uri) => `\x1b]8;;${to}\x07${text}\x1b]8;;\x07`;
  const shown = async (...rows) => {
    const terminal = new Terminal({ cols: 36, rows: 10, scrollback: 50, allowProposedApi: true });
    await new Promise((resolve) => terminal.write(rows.join(''), resolve));
    return (row, col) => { const link = linkAt(terminal, row, col); return link && link.cells.map((run) => `${run.row}:${run.from}-${run.to}`).join(' '); };
  };
  // As Codex 0.180 writes one: two rows in one go, the third by itself, and then
  // a part of the second again.
  const at = await shown(
    '\x1b[1;3HFind it at',
    `\x1b[2;3H\x1b]8;;${uri}\x07https://example.com/search/results\x1b[3;3H?query=terminal&tab=comments&page=\x1b]8;;\x07`,
    `\x1b[4;3H${mark('12#result-44')} now`, `\x1b[3;18H${mark('&tab=comments&page=')}`,
  );
  const whole = '1:2-36 2:2-36 3:2-14';
  for (const [row, col] of [[1, 4], [2, 5], [2, 30], [3, 4]]) assert.equal(at(row, col), whole, `from ${row}, ${col}`);
  assert.equal(at(3, 15), null);
  // Words that lead there, over two rows, and the address below, spelled out.
  const words = await shown(`Read ${mark('how the search')}\r\n  ${mark('works')} first\r\n${mark(uri.slice(0, 36))}`);
  assert.equal(words(0, 7), '0:5-19 1:2-7');
  assert.equal(words(1, 3), '0:5-19 1:2-7');
  assert.equal(words(2, 3), '2:0-36');
  // In a table, with another column after it.
  const table = await shown(`\u2502 ${mark('how the')} \u2502 one  \u2502\r\n\u2502 ${mark('search is')} \u2502 two \u2502\r\n\u2502 ${mark('other', 'https://example.com/')} \u2502`);
  assert.equal(table(1, 4), '0:2-9 1:2-11');
  assert.equal(table(2, 4), '2:2-7');
});

test('a file name below a marked address is not part of it', async () => {
  const terminal = new Terminal({ cols: 44, rows: 8, scrollback: 50, allowProposedApi: true });
  const uri = 'https://gerrit.example.com/c/build/+/101';
  await new Promise((resolve) => terminal.write(`  \x1b]8;id=a;${uri}\x07${uri}\x1b]8;;\x07\r\n  docs/setup.md`, resolve));
  assert.deepEqual(linkAt(terminal, 0, 9), { uri, cells: [{ row: 0, from: 2, to: 42 }] });
  assert.equal(linkAt(terminal, 1, 5), null);
});

test('a link the CLI broke with a row of its own is whole on each of its rows', async () => {
  const terminal = new Terminal({ cols: 44, rows: 8, scrollback: 50, allowProposedApi: true });
  await new Promise((resolve) => terminal.write([
    '漢https://gerrit.example.com/c/platform/buil', '  d/+/123456 is the change',
  ].join('\r\n'), resolve));
  const whole = { uri: 'https://gerrit.example.com/c/platform/build/+/123456', cells: [{ row: 0, from: 2, to: 44 }, { row: 1, from: 2, to: 12 }] };
  assert.deepEqual(linkAt(terminal, 0, 2), whole);
  assert.deepEqual(linkAt(terminal, 1, 11), whole);
  assert.equal(linkAt(terminal, 1, 13), null);
});

test('on Windows an app takes the front with an empty input, and lets another have it', () => {
  const calls = [];
  const loadKoffi = () => ({ load: (dll) => ({ func: (signature) => (...args) => {
    calls.push([dll, /(\w+)\(/.exec(signature)[1], ...args]);
    return 1;
  } }) });
  const windows = createForeground({ platform: 'win32', pointerSize: 8, loadKoffi });
  windows.allowOthers();
  windows.claim();
  assert.deepEqual(calls, [
    ['user32.dll', 'AllowSetForegroundWindow', 0xFFFFFFFF],
    ['user32.dll', 'SendInput', 1, Buffer.alloc(40), 40],
  ]);
  const said = [];
  createForeground({ platform: 'win32', loadKoffi: () => { throw new Error('no koffi'); }, log: (line) => said.push(line) }).claim();
  assert.match(said[0], /no koffi/, 'a window without it goes on');
  createForeground({ platform: 'darwin', loadKoffi: () => assert.fail('for Windows alone') }).claim();
});

test('after a web link the panel is offered, or said to be closed to who has it, until told not to', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-offer-'));
  try {
    const inWindow = () => createPanelOffer({ dir });
    const first = inWindow();
    assert.equal(first.afterLink().page, 'chromePanel');
    assert.equal(first.afterLink(), null, 'once in a window');
    const second = inWindow();
    assert.ok(second.afterLink(), 'left alone, once more in the next');
    second.decline();
    assert.equal(inWindow().afterLink(), null, 'closed, in none');
    // Who has it is told that it is closed, by the same rule.
    fs.writeFileSync(path.join(dir, SEEN_FILE), '');
    const third = inWindow();
    assert.match(third.afterLink().text, /Shift\+Y/);
    assert.equal(third.afterLink(), null, 'once in a window');
    const fourth = createPanelOffer({ dir, platform: 'win32' });
    assert.match(fourth.afterLink().text, /Press Ctrl\+Shift\+Y/);
    fourth.decline();
    assert.equal(inWindow().afterLink(), null, 'closed, in none');
    // Without Chrome, and then with it.
    const without = createPanelOffer({ dir: path.join(dir, 'new'), chrome: false });
    assert.match(without.afterLink().text, /With Google Chrome installed/);
    without.decline();
    assert.equal(createPanelOffer({ dir: path.join(dir, 'new'), chrome: false }).afterLink(), null);
    assert.match(createPanelOffer({ dir: path.join(dir, 'new') }).afterLink().text, /Set it up/);
    // The extension added while a window is open: both have their turn there.
    for (const name of ['offer-closed', 'reminder-closed', SEEN_FILE]) fs.rmSync(path.join(dir, name));
    const both = inWindow();
    assert.match(both.afterLink().text, /Set it up/);
    fs.writeFileSync(path.join(dir, SEEN_FILE), '');
    assert.match(both.afterLink().text, /Shift\+Y/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the panel is for whoever has Chrome, unless the config says no', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-home-'));
  try {
    assert.equal(hasChrome({ platform: 'darwin', home }), false);
    fs.mkdirSync(path.join(home, 'Library/Application Support/Google/Chrome'), { recursive: true });
    assert.equal(hasChrome({ platform: 'darwin', home }), true);
    assert.equal(hasChrome({ platform: 'win32', home, env: { LOCALAPPDATA: home } }), false);
    fs.mkdirSync(path.join(home, 'Google', 'Chrome', 'User Data'), { recursive: true });
    assert.equal(hasChrome({ platform: 'win32', home, env: { LOCALAPPDATA: home } }), true);
    assert.equal(hasChrome({ platform: 'win32', home, env: {} }), false);
    fs.mkdirSync(path.join(home, '.agent-term'));
    const on = (config) => {
      fs.writeFileSync(path.join(home, '.agent-term/config.json'), JSON.stringify(config));
      const env = { ...process.env, HOME: home, AGENT_TERM_CHROME_PANEL: '' };
      return execFileSync(process.execPath, ['-p', `require(${JSON.stringify(path.join(__dirname, '../src/stream/config'))}).CHROME_PANEL`], { env, encoding: 'utf8' }).trim();
    };
    if (process.platform !== 'win32') assert.deepEqual([on({}), on({ chromePanel: false })], ['true', 'false']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the extension is written whole, and has another build when Chrome has to load it again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atx-'));
  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist/chrome-panel');
  fs.cpSync(path.join(__dirname, '../src/chrome-panel'), path.join(src, 'chrome-panel'), { recursive: true });
  fs.mkdirSync(dist, { recursive: true });
  for (const name of ['panel.js', 'panel.css', 'page.js', 'box.js', 'ground.js', 'host.js']) fs.writeFileSync(path.join(dist, name), '');
  const set = () => {
    const { extension } = setUpPanel({ dir: path.join(dir, 'panel'), srcDir: src, distDir: path.join(dir, 'dist'), electron: process.execPath, registerIn: path.join(dir, 'hosts') });
    const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
    for (const files of [manifest.icons, manifest.action.default_icon]) {
      for (const [size, file] of Object.entries(files)) {
        const image = fs.readFileSync(path.join(extension, file));
        assert.equal(image.toString('latin1', 1, 4), 'PNG');
        assert.equal(image.readUInt32BE(16), Number(size), file);
      }
    }
    return manifest.version_name;
  };
  const first = set();
  assert.equal(set(), first);
  fs.copyFileSync(path.join(src, 'chrome-panel/icons/32.png'), path.join(src, 'chrome-panel/icons/16.png'));
  assert.throws(set, /16\.png/); // the size of it is what Chrome was told
  fs.copyFileSync(path.join(__dirname, '../src/chrome-panel/icons/16.png'), path.join(src, 'chrome-panel/icons/16.png'));
  fs.appendFileSync(path.join(src, 'chrome-panel/icons/16.png'), Buffer.from([0]));
  assert.notEqual(set(), first);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('what the pointer is on is the window\'s to say, to the panel that shows the terminal', () => withServer(async ({ server, events, join, until }) => {
  const [one, two] = [join(), join()];
  const spot = { up: 1, col: 2, text: 'a/file.md' };
  one.say({ type: 'take', cols: 40 });
  await until(() => events.some(([kind]) => kind === 'take'));
  two.say({ type: 'press', spot, ms: 5 }); // it has no terminal
  one.say({ type: 'over', n: 7, spot, keys: { metaKey: true, other: 1 } });
  one.say({ type: 'press', spot, ms: 5 });
  one.say({ type: 'press-off' });
  one.say({ type: 'image', data: 'good' });
  one.say({ type: 'image', data: 'bad' });
  await until(() => one.heard.some(({ type }) => type === 'said'));
  const keys = { ctrlKey: false, metaKey: false, altKey: false };
  assert.deepEqual(events.filter(([kind]) => /^(over|press|image)$/.test(kind)), [
    ['over', { n: 7, spot, keys: { ...keys, metaKey: true } }],
    ['press', { spot, ms: 5, keys }],
    ['press', null],
    ['image', 'good'],
    ['image', 'bad'],
  ]);
  server.say({ type: 'pressable', n: 7, cells: [] });
  await until(() => one.heard.some(({ type }) => type === 'pressable'));
  assert.equal(two.heard.some(({ type }) => type === 'pressable'), false);
}));

test('a panel is told when its window has another name', () => withServer(async ({ server, events, join, until }) => {
  server.tellName(); // to nobody
  const panel = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  server.tellName();
  session.title = 'the first prompt';
  server.tellName();
  server.tellName();
  await until(() => panel.heard.length >= 2);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(panel.heard.map((m) => m.title), ['one', 'the first prompt']);
  session.title = 'one';
}));

test('a session comes forward in the panel that has its terminal, shown or not', () => withServer(async ({ server, events, join, until }) => {
  assert.equal(await server.comeForward(), false, 'no panel');
  const panel = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  panel.say({ type: 'beside', url: 'https://example.com/its', chosen: true });
  panel.say({ type: 'describe' }); // answered after it
  await until(() => panel.heard.some((m) => m.pages));
  const asks = async (ok) => {
    panel.heard.length = 0;
    const came = server.comeForward();
    await until(() => panel.heard.some((m) => m.type === 'come-forward'));
    assert.deepEqual(panel.heard.find((m) => m.type === 'come-forward').pages, ['https://example.com/its']);
    panel.say({ type: 'opened', ok });
    assert.equal(await came, ok);
  };
  await asks(true);
  await asks(false);
  panel.say({ type: 'park' });
  await asks(true);
  panel.say({ type: 'yield' });
  await until(() => events.length === 2);
  assert.equal(await server.comeForward(), false, 'given back, it is in its window');
}));

test('a link clicked in the window goes to the panel that had its terminal last', () => withServer(async ({ server, events, join, until }) => {
  assert.equal(await server.open('https://example.com/a'), false, 'no panel has had it');
  const other = join();
  other.say({ type: 'describe' });
  await until(() => other.heard.length === 1);
  assert.ok(Date.now() - other.heard[0].linkAt < 5000, 'a panel opened now can tell what it was opened for');
  for (const [browser, here] of [['Microsoft Edge', false], ['Google Chrome', true], ['', false]]) {
    session.browser = browser;
    await server.open('https://example.com/a');
    other.heard.length = 0;
    other.say({ type: 'describe' });
    await until(() => other.heard.length === 1);
    assert.equal(other.heard[0].linkInChrome, here, `and whether its tab is that of the link: ${browser || 'unknown'}`);
  }
  assert.equal(await server.open('https://example.com/a'), false, 'one that only looked is not asked');
  const panel = join();
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  panel.say({ type: 'yield' });
  await until(() => events.length === 2);
  for (const ok of [true, false]) {
    const opened = server.open('https://example.com/b');
    await until(() => panel.heard.some((m) => m.type === 'open' && m.url === 'https://example.com/b'));
    panel.heard.length = 0;
    panel.say({ type: 'opened', ok });
    assert.equal(await opened, ok);
  }
  // From a window with no CLI running, it brings the folder of the shell, and is not its page.
  const pageOf = async (url) => {
    other.heard.length = 0;
    other.say({ type: 'describe', url });
    await until(() => other.heard.length === 1);
    return other.heard[0].page;
  };
  assert.ok((await pageOf('https://example.com/b')).at);
  const alone = server.open('https://example.com/alone', { folder: '/work/a' });
  await until(() => panel.heard.some((m) => m.type === 'open' && m.folder === '/work/a'));
  panel.say({ type: 'opened', ok: true });
  assert.equal(await alone, true);
  assert.equal(await pageOf('https://example.com/alone'), null);
  const waiting = server.open('https://example.com/c');
  panel.socket.destroy();
  assert.equal(await waiting, false, 'closed before it answered');
}));

test('the window knows the session\'s tabs while a panel has its terminal, and asks for one', () => withServer(async ({ server, events, join, until }) => {
  const [panel, other] = [join(), join()];
  const tabs = [{ id: 7, title: 'One', url: 'https://a.example/1' }, { id: 8, title: 'Two', url: 'https://a.example/2' }];
  panel.say({ type: 'tabs', tabs }); // not its terminal yet
  panel.say({ type: 'selector' });
  panel.say({ type: 'take', cols: 45 });
  await until(() => events.length === 1);
  assert.deepEqual(server.tabs(), []);
  panel.say({ type: 'tabs', tabs: [...tabs, { title: 'no number' }, null] });
  await until(() => events.length === 2);
  assert.deepEqual(server.tabs(), tabs);
  const came = server.comeForward({ tab: 8 });
  await until(() => panel.heard.some(({ type }) => type === 'come-forward'));
  assert.equal(panel.heard.find(({ type }) => type === 'come-forward').tab, 8);
  panel.say({ type: 'opened', ok: true });
  assert.equal(await came, true);
  panel.say({ type: 'take', cols: 60 }); // a change of width is no change of tabs
  panel.say({ type: 'selector' });
  await until(() => events.length === 4);
  other.say({ type: 'take', cols: 45 });
  await until(() => events.length === 6);
  assert.deepEqual(server.tabs(), []);
  server.giveBack('yield');
  assert.deepEqual(events.map(([kind, what]) => (kind === 'tabs' ? [kind, what] : kind)),
    ['take', ['tabs', [7, 8]], 'take', 'selector', ['tabs', []], 'take', 'return']);
}));

test('a switch to a window with one tab goes there after a moment, unless the user or AgentTerm is up to something in it', async () => {
  const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const run = async (tabs, act, comes = true) => {
    const did = [];
    const switched = createSwitched({ tabs: () => tabs, go: async (id) => { did.push(id); return comes; }, say: (on) => did.push(on), waitMs: 30 });
    await act(switched, tabs);
    await later(80);
    return did;
  };
  const one = () => [{ id: 7 }];
  assert.deepEqual(await run(one(), (it) => it.focused()), [true, 7], 'the words stay until Chrome covers them');
  assert.deepEqual(await run(one(), async (it) => { it.focused(); await later(60); it.left(); }), [true, 7, false]);
  assert.deepEqual(await run(one(), (it) => it.focused(), false), [true, 7, false], 'Chrome does not come');
  assert.deepEqual(await run([], (it) => it.focused()), [], 'its terminal is here');
  assert.deepEqual(await run([{ id: 7 }, { id: 8 }], (it) => it.focused()), [], 'several are listed');
  assert.deepEqual(await run(one(), (it, tabs) => { it.focused(); tabs.push({ id: 8 }); }), [true, false], 'a second one opens meanwhile');
  assert.deepEqual(await run(one(), (it) => { it.focused(); it.left(); }), [true, false], 'the focus went on');
  assert.deepEqual(await run(one(), (it) => { it.focused(); it.used(); }), [true, false], 'a key is pressed');
  assert.deepEqual(await run(one(), (it) => { it.bring(); it.focused(); }), [], 'AgentTerm brought it');
  assert.deepEqual(await run(one(), (it) => { it.focused(); it.bring(); }), [true, false], 'or is said to have a moment late');
  assert.deepEqual(await run(one(), (it) => { it.bring(); it.focused(); it.left(); it.focused(); }), [true, 7], 'the next switch is the user\'s');
});

test('tabs of one title are told apart by what differs in their addresses', () => {
  const where = (...tabs) => tabRows(tabs.map(([title, url], id) => ({ id, title, url }))).map((row) => row.where);
  assert.deepEqual(where(['A', 'https://a.example/1'], ['B', 'https://a.example/2']), ['', '']);
  assert.deepEqual(where(['A', 'https://a.example/1?x=1#y'], ['A', 'https://a.example/2'], ['B', 'https://b.example/']), ['/1?x=1#y', '/2', '']);
  assert.deepEqual(where(['A', 'https://a.example/1'], ['A', 'https://b.example/1']), ['a.example/1', 'b.example/1']);
  assert.deepEqual(where(['A', 'https://a.example/1'], ['A', 'not an address']), ['a.example/1', '']);
});
