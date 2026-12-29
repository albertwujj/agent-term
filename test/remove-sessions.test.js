'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const log = require('../src/sessions-log');
const { removeSessions } = require('./remove-sessions');

function dataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-remove-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [id, prompt] of [[1, 'fix the login page'], [2, 'a check of the login page'], [3, 'write the docs']]) {
    log.appendEvent(dir, { e: 'started', id, hue: 10 });
    log.appendEvent(dir, { e: 'cli', id, cli: 'claude' });
    log.appendEvent(dir, { e: 'prompt', id, prompt });
  }
  return dir;
}
const textOf = (dir) => fs.readFileSync(path.join(dir, 'sessions.jsonl'), 'utf8');
const idsOf = (dir) => log.menuList(dir, { guiSession: null }).map(({ id }) => id).sort();

test('a session is taken out, and every other line stays as it is', (t) => {
  const dir = dataDir(t);
  fs.appendFileSync(path.join(dir, 'sessions.jsonl'), 'not json\n{"e":"of no session", "t":1}\n');
  const was = textOf(dir);
  assert.deepEqual(removeSessions(dir, [2]), { removed: [2], open: [], unknown: [] });
  assert.deepEqual(idsOf(dir), [1, 3]);
  assert.equal(textOf(dir), was.split('\n').filter((line) => !line.includes('"id":2')).join('\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'sessions-before-removal.jsonl'), 'utf8'), was);
  removeSessions(dir, [3]);
  assert.deepEqual(idsOf(dir), [1], 'and once more, over the copy of the last time');
});

test('a session with a window, or that is not there, is left, and the log untouched', (t) => {
  const dir = dataDir(t);
  log.writeActiveFile(dir, 1, { pid: 99999999, bootTime: 0 });
  const was = textOf(dir);
  assert.deepEqual(removeSessions(dir, [1, 7]), { removed: [], open: [1], unknown: [7] });
  assert.equal(textOf(dir), was);
});

test('what a window had the old file open for is kept', (t) => {
  const dir = dataDir(t);
  const old = fs.openSync(path.join(dir, 'sessions.jsonl'), 'a');
  removeSessions(dir, [2], { replaced: () => {
    fs.writeSync(old, '{"e":"title","id":1,"title":"Login page fixed"}\n{"e":"closed","id":2}\n');
    fs.closeSync(old);
  } });
  assert.match(textOf(dir), /Login page fixed/);
  assert.doesNotMatch(textOf(dir), /"id":2/);
});

test('nothing is lost while other processes write to the log', async (t) => {
  const dir = dataDir(t);
  const write = `const log = require(${JSON.stringify(require.resolve('../src/sessions-log'))}); let n = 0;
    const timer = setInterval(() => { log.appendEvent(${JSON.stringify(dir)}, { e: 'title', id: Number(process.argv[1]), title: 'n' + n }); n += 1; if (n === 900) clearInterval(timer); }, 1);`;
  const writers = [1, 3].map((id) => new Promise((resolve) => { spawn(process.execPath, ['-e', write, String(id)], { stdio: 'inherit' }).on('close', resolve); }));
  await new Promise((resolve) => setTimeout(resolve, 250));
  for (let id = 10; id < 14; id += 1) {
    log.appendEvent(dir, { e: 'started', id });
    execFileSync(process.execPath, [path.join(__dirname, 'remove-sessions.js'), '--data', dir, String(id)]);
  }
  await Promise.all(writers);
  for (const id of [1, 3]) {
    const titles = log.readLog(dir).filter((event) => event.id === id && event.e === 'title').map(({ title }) => title);
    assert.equal(new Set(titles).size, 900, `${id}: each there`);
    assert.equal(titles.length, 900, `${id}: once`);
  }
});
