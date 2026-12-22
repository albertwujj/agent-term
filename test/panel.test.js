// The Chrome panel's parts that need no window: the messages, who has the
// terminal, and the old copy a change of width leaves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Terminal } = require('@xterm/xterm');
const { line, lineReader, nativeFrame, nativeReader, parts } = require('../src/panel/wire');
const { createPanelServer } = require('../src/panel/server');
const { dropStale } = require('../src/panel/repaint');
const { createPanelHold, endsMidSequence } = require('../src/panel/page');
const { extensionId, launcher } = require('../src/panel/setup');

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
});

test('output that stops inside an escape sequence is told', () => {
  for (const text of ['\x1b', '\x1b[3', '\x1b]0;title', '\x1bP$q', '\x1b(', 'x\x1b[?20']) assert.equal(endsMidSequence(text), true, JSON.stringify(text));
  for (const text of ['', 'x', '\x1b[31mred', '\x1b]0;t\x07', '\x1b]0;t\x1b\\', '\x1b(B', '\x1b7']) assert.equal(endsMidSequence(text), false, JSON.stringify(text));
});

async function withServer(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-'));
  const events = [];
  const server = createPanelServer({
    dir,
    describe: () => ({ title: 'one' }),
    onTake: (take) => events.push(['take', take.id, take.cols]),
    onInput: (data) => events.push(['input', data]),
    onReturn: (reason) => events.push(['return', reason]),
    onShow: () => {},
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
  await until(() => panel.heard.length === 5);
  assert.deepEqual(panel.heard.map((m) => m.data || m.type), ['copy', 'screen with one', 'copied', 'two', 'three']);
  panel.say({ type: 'input', data: 'k' });
  await until(() => events.length === 2);
  panel.socket.destroy();
  await until(() => events.length === 3);
  assert.deepEqual(events, [['take', 1, 45], ['input', 'k'], ['return', 'closed']]);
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
  await until(() => events.length === 2 && first.heard.length === 1);
  assert.deepEqual(first.heard, [{ type: 'returned', reason: 'elsewhere' }]);
  first.say({ type: 'input', data: 'x' });
  first.say({ type: 'yield' });
  second.say({ type: 'input', data: 'y' });
  await until(() => events.length === 3);
  assert.deepEqual(events[2], ['input', 'y']);
  server.copy({ id: 1, cols: 45, rows: 30, data: 'late', after: 0 }); // the first take's
  server.giveBack('taken-back');
  await until(() => second.heard.length === 1);
  assert.deepEqual(second.heard, [{ type: 'returned', reason: 'taken-back' }]);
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
    terminal.resize(cols, 12);
    const start = terminal.buffer.active.baseY;
    await write(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(12)}\x1b[H${said.slice(-8).join('\r\n')}\r\n${box(cols)}`);
    const dropped = dropStale(terminal, start);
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
  await write('\x1b[H\x1b[JSomething else entirely is printed here, and has no copy above it.');
  assert.equal(dropStale(terminal, start), 0);
  assert.equal(terminal.buffer.active.length, rows);
});

test('a banner drawn anew for each width goes with the old copy under it', async () => {
  const terminal = new Terminal({ cols: 120, rows: 14, scrollback: 1000, allowProposedApi: true });
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
  const banner = (cols) => (cols > 80 ? '▐▛███▛█  Some CLI v1.2\r\n▝▜█████  Model · Plan\r\n  ~/project' : '▐▛███▛█  Model\r\n▝▜█████  Plan\r\n  ~/project');
  const said = Array.from({ length: 6 }, (_, i) => `Line ${i + 1} of the answer has a sentence of its own, long enough that a narrow terminal wraps it.`);
  const screen = (cols) => `${banner(cols)}\r\n${said.join('\r\n')}\r\n> `;
  await write(`$ cli\r\n${screen(120)}`);
  for (const cols of [45, 120, 45, 120]) {
    terminal.resize(cols, 14);
    const start = terminal.buffer.active.baseY;
    await write(`\x1b[H${'\x1b[2K\x1b[1B'.repeat(14)}\x1b[H${screen(cols)}`);
    dropStale(terminal, start);
    const rows = [];
    for (let y = 0; y < terminal.buffer.active.length; y += 1) rows.push(terminal.buffer.active.getLine(y).translateToString(true));
    assert.equal(rows.filter((row) => row.startsWith('▐▛███▛█')).length, 1, `${cols}: one banner`);
    for (let i = 1; i <= 6; i += 1) assert.equal(rows.filter((row) => row.startsWith(`Line ${i} of`)).length, 1, `${cols}: line ${i}`);
  }
});

test('a CLI slow to answer a change of width leaves no old copy either', async () => {
  const terminal = new Terminal({ cols: 120, rows: 12, scrollback: 1000, allowProposedApi: true });
  const copies = [];
  let id = 1;
  const hold = createPanelHold({
    terminal,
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

test('the helper is started from any folder name, and for this extension only', () => {
  assert.match(launcher({ platform: 'darwin', electron: "/A b/it's", script: '/s' }), /exec '\/A b\/it'\\''s' '\/s'\n$/);
  const { key } = require('../src/chrome-panel/manifest.json');
  assert.equal(extensionId(key), 'jhghhhdhdffnfmbadcmfjdkcbglmjnko');
});
