// Which tile of the Dock is this process's (src/dock-tiles.js), with a Dock of the test's own.
const { test } = require('node:test');
const assert = require('node:assert');
const { createDockTiles } = require('../src/dock-tiles');

// Tiles are { name }, 10 points wide each; the same tile is handed out as another object
// each time, as macOS does. held: how many are out.
function dockOf(...tiles) {
  const dock = { tiles, held: 0, answers: true, trusted: true, opened: 0 };
  const hand = (tile) => { dock.held += 1; return { tile }; };
  const isOurs = ({ tile }) => dock.tiles.includes(tile) && tile.name === 'AgentTerm';
  dock.mine = () => createDockTiles({
    isTrusted: () => dock.trusted,
    name: 'AgentTerm',
    open() {
      dock.opened += 1;
      return {
        same: (a, b) => a.tile === b.tile,
        release: () => { dock.held -= 1; },
        isOurs,
        at: ({ x }) => (dock.answers ? (dock.tiles[Math.floor(x / 10)] ? hand(dock.tiles[Math.floor(x / 10)]) : null) : undefined),
        ours: () => (dock.answers ? dock.tiles.filter((tile) => tile.name === 'AgentTerm').map(hand) : []),
      };
    },
  });
  return dock;
}
const one = () => ({ name: 'AgentTerm' });
const other = (name) => ({ name });
const where = (tiles, dock) => dock.tiles.map((_tile, i) => tiles.isMine({ x: i * 10 + 5 }));

test('a process knows its tile as the last to come, and follows it', () => {
  const dock = dockOf(other('Finder'), one());
  const first = dock.mine();
  assert.equal(first.claimLast(), true);
  dock.tiles.push(one());
  const second = dock.mine();
  assert.equal(second.claimLast(), true);
  assert.deepEqual(where(first, dock), [false, true, false]);
  assert.deepEqual(where(second, dock), [false, false, true]);
  dock.tiles.splice(0, 0, dock.tiles.pop()); // dragged to the front
  assert.deepEqual(where(first, dock), [false, false, true]);
  assert.deepEqual(where(second, dock), [true, false, false]);
  assert.equal(first.isMine({ x: 500 }), false);
  assert.equal(dock.held, 2, 'and holds on to that one alone');
});

test('one that comes back is the one that was not there before', () => {
  const dock = dockOf(one(), one());
  const tiles = dock.mine();
  tiles.expect();
  assert.equal(tiles.claimLast(), false, 'not there yet');
  dock.tiles.splice(1, 0, one()); // wherever it is put
  assert.equal(tiles.claimLast(), true);
  assert.deepEqual(where(tiles, dock), [false, true, false]);
  assert.equal(dock.held, 1);
});

test('a click settles whose it is', () => {
  const dock = dockOf(other('Finder'), one(), one());
  const tiles = dock.mine();
  tiles.claimLast();
  assert.equal(tiles.claimAt({ x: 15 }), true);
  assert.deepEqual(where(tiles, dock), [false, true, false]);
  assert.equal(tiles.claimAt({ x: 5 }), false, 'the tile of another app is not');
  assert.equal(tiles.claimAt({ x: 500 }), false);
  assert.deepEqual(where(tiles, dock), [false, true, false]);
  assert.equal(dock.held, 1);
});

test('until it knows, any of ours will do', () => {
  const dock = dockOf(other('Finder'), one(), one());
  const tiles = dock.mine();
  assert.deepEqual(where(tiles, dock), [false, true, true]);
  tiles.claimLast();
  dock.tiles = dock.tiles.map(({ name }) => ({ name })); // the Dock made them anew
  assert.deepEqual(where(tiles, dock), [false, true, true]);
  tiles.claimLast();
  dock.answers = false;
  assert.equal(tiles.isMine({ x: 25 }), false);
  dock.answers = true;
  assert.deepEqual(where(tiles, dock), [false, true, true]);
  assert.equal(dock.held, 0);
});

test('without the permission, or a Dock to ask, it cannot tell', () => {
  const dock = dockOf(one());
  dock.trusted = false;
  const tiles = dock.mine();
  assert.deepEqual([tiles.expect(), tiles.claimLast(), tiles.claimAt({ x: 5 }), tiles.isMine({ x: 5 })], [false, false, false, null]);
  assert.equal(dock.opened, 0);
  const lines = [];
  const broken = createDockTiles({ isTrusted: () => true, name: 'AgentTerm', open() { throw new Error('no such library'); }, log: (line) => lines.push(line) });
  assert.deepEqual([broken.isMine({ x: 5 }), broken.isMine({ x: 5 }), lines.length], [null, null, 1]);
});
