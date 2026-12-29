// What the terminal sends the hub, and what it does with the answers
// (src/stream/client.js, stream-state.js), against a hub made up here.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let answer = () => ({});
const posts = [];
const fetch = async (url, { body }) => {
  const { pathname } = new URL(url);
  const post = { path: pathname.replace(/^\/runs\/[^/]+/, '') || '/runs', body: JSON.parse(body) };
  const { status = 200, json = {} } = await answer(post);
  if (status === 200) posts.push(post);
  return { ok: status === 200, status, json: async () => json };
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? { session: { defaultSession: { fetch } } } : load(name, ...rest));
process.env.AGENT_STREAM_HUB_URL = 'http://127.0.0.1:1';
const { StreamClient } = require('../src/stream/client');
const { StreamState } = require('../src/stream/stream-state');
Module._load = load;

const until = async (what, met) => {
  for (let i = 0; i < 400 && !met(); i += 1) await new Promise((done) => { setTimeout(done, 5); });
  assert.ok(met(), what);
};
const push = (first, more = {}) => ({ gen: 7, oldest: 0, first, base: first + 1, cols: 80, rows: [{ text: `row ${first}` }, { text: '' }], ...more });

function open(t, handlers = {}) {
  posts.length = 0;
  answer = () => ({});
  const client = new StreamClient(handlers);
  const state = new StreamState({ client });
  client.getRegistration = () => state.getRegistration();
  t.after(() => { client.stop(); answer = () => ({}); });
  return { client, state };
}

test('a run is told to the hub, and then the terminal sends it a page', async (t) => {
  let asked = 0;
  const { state } = open(t, { onBehind: () => { asked += 1; } });
  state.onBufferUpdate(push(0));
  assert.equal(asked, 0);
  state.setTitle('fix it');
  await until('registered', () => asked === 1);
  state.onBufferUpdate(push(1, { alt: true }));
  await until('pushed', () => posts.length === 2);
  assert.equal(posts[0].path, '/runs');
  const { seq, payload } = posts[1].body;
  assert.equal(seq, 1);
  assert.deepEqual([payload.gen, payload.oldest, payload.first, payload.base, payload.alt], [7, 0, 1, 2, true]);
});

test('the hub is told a name that changed, once', async (t) => {
  let asked = 0;
  const { state } = open(t, { onBehind: () => { asked += 1; } });
  state.setTitle(`a pasted log ${'x'.repeat(20_000)}`);
  await until('registered', () => asked === 1);
  state.setTitle('why does it loop');
  state.setTitle('why does it loop');
  state.onBufferUpdate(push(1));
  await until('pushed', () => posts.some(({ path }) => path === '/snapshot'));
  const runs = posts.filter(({ path }) => path === '/runs').map(({ body }) => body);
  assert.deepEqual(runs.map(({ title }) => title.slice(0, 12)), ['a pasted log', 'why does it ']);
  assert.ok(runs[0].title.length <= 1000, 'the hub takes no more than 16 KB');
  assert.equal(runs[1].runId, runs[0].runId);
});

test('a hub that has forgotten the run gets it again, and a page', async (t) => {
  let asked = 0;
  const { state } = open(t, { onBehind: () => { asked += 1; } });
  state.setTitle('fix it');
  await until('registered', () => asked === 1);
  let knows = false;
  answer = ({ path }) => { if (path === '/runs') knows = true; return knows ? {} : { status: 404 }; };
  state.onBufferUpdate(push(1));
  await until('registered again', () => asked === 2);
});

test('the rows the hub asks for, with any answer, are sent', async (t) => {
  const wants = [];
  const { state } = open(t, { onWant: (want) => { wants.push(want); state.onRows({ gen: want.gen, first: want.from, end: want.to, rows: [] }); } });
  state.setTitle('fix it');
  const want = { gen: 7, from: 20, to: 40 };
  answer = ({ path }) => (path === '/snapshot' ? { json: { want } } : {});
  state.onBufferUpdate(push(50));
  await until('sent', () => posts.some(({ path }) => path === '/rows'));
  assert.deepEqual(wants, [want]);
  assert.deepEqual(posts.find(({ path }) => path === '/rows').body, { gen: 7, first: 20, end: 40, rows: [] });
});

test('pushes dropped while the hub is away: each other one is sent once, and the terminal begins anew', async (t) => {
  let asked = 0;
  const { state } = open(t, { onBehind: () => { asked += 1; } });
  state.setTitle('fix it');
  await until('registered', () => asked === 1);
  let arrive;
  const held = new Promise((done) => { arrive = done; });
  answer = async () => { await held; return {}; };
  for (let i = 0; i < 50; i += 1) state.onBufferUpdate(push(100 + i));
  assert.equal(asked, 1);
  for (let i = 50; i < 60; i += 1) state.onBufferUpdate(push(100 + i));
  arrive();
  await until('all sent', () => posts.length === 51);
  // The one under way is the queue's first until it has arrived.
  assert.deepEqual(posts.slice(1).map(({ body }) => body.seq), [1, ...Array.from({ length: 49 }, (_, i) => 12 + i)]);
  assert.equal(asked, 2);
});

test('a push dropped behind a heartbeat under way is noticed too', async (t) => {
  let asked = 0;
  const { client, state } = open(t, { onBehind: () => { asked += 1; } });
  state.setTitle('fix it');
  await until('registered', () => asked === 1 && client.state === 'connected');
  let arrive;
  const held = new Promise((done) => { arrive = done; });
  answer = async () => { await held; return {}; };
  client.activityChanged();
  for (let i = 0; i < 50; i += 1) state.onBufferUpdate(push(100 + i));
  arrive();
  await until('told', () => asked === 2);
  assert.deepEqual(posts.slice(1).filter(({ path }) => path === '/snapshot').map(({ body }) => body.seq), Array.from({ length: 49 }, (_, i) => 2 + i));
});
