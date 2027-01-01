// Which tabs go in a group of their session's in Chrome, and which leave one.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { NONE, colorOf, indexFor, nameFor, planGroups, recognize } = require('../src/panel/group-plan');

// Tabs as [id, session, group, more]: session is what the tab is with, group its groupId.
function plan(rows, { ours = {}, states = {} } = {}) {
  const tabs = rows.map(([id, , groupId = NONE, more = {}]) => ({ id, groupId, windowId: 1, pinned: false, url: `https://example.com/${id}`, ...more }));
  const with_ = new Map(rows.map(([id, session]) => [id, session]));
  return planGroups({
    tabs,
    here: 1,
    ours: new Map(Object.entries(ours).map(([id, record]) => [Number(id), { id: Number(id), title: 'a name', ...record }])),
    sessionOf: ({ id }) => with_.get(id),
    state: (session) => states[session] || 'live',
  });
}
const NOTHING = { ungroup: [], join: [] };

test('the tabs of a session are in a group, one alone too', () => {
  assert.deepEqual(plan([[1, null], [2, null]]), NOTHING);
  assert.deepEqual(plan([[1, 7], [2, null], [3, 8], [4, 7]]).join, [{ session: 7, group: null, tabs: [1, 4] }, { session: 8, group: null, tabs: [3] }]);
  assert.deepEqual(plan([[1, 7, 50], [2, 7, 50]], { ours: { 50: { session: 7 } } }), NOTHING, 'as it is');
  assert.deepEqual(plan([[1, 7, 50], [2, 7, 50], [3, 7]], { ours: { 50: { session: 7 } } }).join, [{ session: 7, group: 50, tabs: [3] }]);
  assert.deepEqual(plan([[1, 7, 50], [2, null]], { ours: { 50: { session: 7 } } }), NOTHING, 'the last one stays in it');
  assert.deepEqual(plan([[1, 7, 50], [2, null, 50]], { ours: { 50: { session: 7 } } }), { ungroup: [2], join: [] }, 'and one of no session leaves it');
});

test('the first session there ever was has the number 0', () => {
  assert.deepEqual(plan([[1, 0], [2, 0]]).join, [{ session: 0, group: null, tabs: [1, 2] }]);
});

test('a tab that goes with another session goes to its group', () => {
  const ours = { 50: { session: 7 }, 60: { session: 8 } };
  assert.deepEqual(plan([[1, 7, 50], [2, 7, 50], [3, 8, 50], [4, 8, 60], [5, 8, 60]], { ours }), { ungroup: [], join: [{ session: 8, group: 60, tabs: [3] }] });
  assert.deepEqual(plan([[1, 7, 50], [2, 7, 50], [3, 8, 50]], { ours }), { ungroup: [], join: [{ session: 8, group: null, tabs: [3] }] }, 'or to a new one');
});

test('the user\'s own groups and pinned tabs are left alone', () => {
  assert.deepEqual(plan([[1, 7, 99], [2, 7, NONE, { pinned: true }]]), NOTHING);
});

test('an empty tab the user has the session on is one of its tabs', () => {
  const empty = { url: 'chrome://newtab/' };
  assert.deepEqual(plan([[1, 7, NONE, empty]]).join, [{ session: 7, group: null, tabs: [1] }]);
  assert.deepEqual(plan([[1, 7, 50], [2, 7, 50, empty]], { ours: { 50: { session: 7 } } }), NOTHING);
});

test('a session that ended leaves its tabs without a group, and one that may come back does not', () => {
  const rows = [[1, 7, 50], [2, 7, 50]];
  const ours = { 50: { session: 7 } };
  assert.deepEqual(plan(rows, { ours, states: { 7: 'missing' } }), NOTHING);
  assert.deepEqual(plan(rows, { ours, states: { 7: 'gone' } }), { ungroup: [1, 2], join: [] });
});

test('a group the user renamed stays, and the session\'s tabs still join it', () => {
  const ours = { 50: { session: 7, renamed: true } };
  assert.deepEqual(plan([[1, 7, 50]], { ours }), NOTHING);
  assert.deepEqual(plan([[1, 7, 50], [2, null, 50]], { ours, states: { 7: 'gone' } }), NOTHING);
  assert.deepEqual(plan([[1, null, 50], [2, 7]], { ours }).join, [{ session: 7, group: 50, tabs: [2] }]);
});

test('groups are made in the window with the panel, and kept right in the others', () => {
  const there = { windowId: 2 };
  assert.deepEqual(plan([[1, 7, NONE, there], [2, 7, NONE, there]]), NOTHING);
  assert.deepEqual(plan([[1, 7], [2, 7, 50, there]], { ours: { 50: { session: 7 } } }).join, [{ session: 7, group: null, tabs: [1] }], 'a group is of one window');
  assert.deepEqual(plan([[1, 8, 50, there]], { ours: { 50: { session: 7 } } }).ungroup, [1]);
});

test('a new tab opens where its session is, and in no other session\'s group', () => {
  // By place: a mail tab, two of session 7 in a group, one of session 8, one of none.
  const tabs = [[null, NONE], [7, 50], [7, 50], [8, NONE], [null, NONE]].map(([session, groupId], index) => ({ session, groupId, index, pinned: false }));
  const at = (session, front) => indexFor({ tabs, front: tabs[front], session, ours: new Map([[50, {}]]), sessionOf: (tab) => tab.session });
  assert.equal(at(7, 1), 2, 'next to the one in front');
  assert.equal(at(7, 0), 3, 'at the end of its group');
  assert.equal(at(8, 1), 4, 'next to its only tab');
  assert.equal(at(9, 1), 3, 'its first, after the group in front');
  assert.equal(at(9, 0), 1);
  assert.equal(at(null, 4), 5);
  assert.equal(indexFor({ tabs: [], front: undefined, session: 7, ours: new Map(), sessionOf: () => null }), -1);
});

test('ours are known by number, and by name after Chrome was started again', () => {
  const records = [{ id: 50, session: 7, title: 'Fix the parser' }, { id: 60, session: 8, title: '' }];
  const known = (groups) => [...recognize(groups, records)].map(([id, { session, renamed = false }]) => [id, session, renamed]);
  assert.deepEqual(known([{ id: 50, title: 'Fix the parser' }, { id: 60, title: '' }, { id: 70, title: 'Mine' }]), [[50, 7, false], [60, 8, false]]);
  assert.deepEqual(known([{ id: 51, title: 'Fix the parser' }, { id: 61, title: '' }]), [[51, 7, false]], 'none by having no name');
  assert.deepEqual(known([{ id: 50, title: 'Release' }]), [[50, 7, true]]);
});

test('the color is the nearest that Chrome has, and the name is one short line', () => {
  assert.deepEqual([28, 60, 90, 150, 200, 262, 300, 345, 10, 5, null].map(colorOf), ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'red', 'pink', 'grey']);
  assert.deepEqual(nameFor({ tile: 'Fix\n  the parser ', title: 'Fix src/parser.js', cli: 'claude' }), { title: 'Fix the parser', unnamed: false });
  assert.equal(nameFor({ tile: 'x'.repeat(500) }).title.length, 80);
});

test('a session with no name has its CLI\'s, which tells no group after Chrome was started again', () => {
  const name = nameFor({ tile: null, title: null, cli: 'claude' });
  assert.deepEqual(name, { title: 'claude', unnamed: true });
  const records = [{ id: 50, session: 7, ...name }];
  assert.equal(recognize([{ id: 50, title: 'claude' }], records).get(50).session, 7);
  recognize([{ id: 50, title: 'claude' }], records).get(50).title = 'Fix the parser';
  assert.equal(records[0].title, 'claude', 'a new name is the caller\'s to keep');
  assert.equal(recognize([{ id: 51, title: 'claude' }], records).size, 0, 'it may be the user\'s own');
});
