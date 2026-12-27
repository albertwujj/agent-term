// Which session a page belongs to, for the Chrome panel to show with it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createPages } = require('../src/panel/pages');
const { whosePage } = require('../src/panel/whose-page');

const change = 'https://gerrit.example.com/c/platform/build/+/12345';
const mail = 'https://mail.example.com/inbox';
const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-pages-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'pages');
};
const { createOpenedFrom } = require('../src/panel/opened-from');

test('a page is the session\'s own by a link or a choice, and only named by the conversation', (t) => {
  const pages = createPages({ dir: folder(t) });
  assert.equal(pages.of(change), null);
  pages.mentioned(change);
  assert.deepEqual(pages.of(change), { at: 0 });
  pages.used(`${change}/7/src/Foo.java`, { chosen: true });
  assert.ok(pages.of(change).at > 0, 'the change, however deep the link went');
  assert.equal(pages.of('chrome://newtab/'), null);
});

test('typing beside a page counts only where the conversation has the page', (t) => {
  const pages = createPages({ dir: folder(t) });
  pages.used(mail);
  assert.equal(pages.of(mail), null);
  pages.mentioned(change);
  pages.used(change);
  assert.ok(pages.of(change).at > 0);
});

test('pages go with the session into another window, and not to the next session', (t) => {
  const dir = folder(t);
  let id = null;
  const first = createPages({ dir, sessionId: () => id });
  first.used(change, { chosen: true }); // before the session had an id
  id = 7;
  assert.ok(first.of(change).at > 0);
  assert.deepEqual(createPages({ dir, sessionId: () => 7 }).recent(), [change]);
  id = null; // it ended
  assert.equal(first.of(change), null);
  id = 8;
  assert.equal(first.of(change), null);
});

test('the session shown is the one the page was made the own of last', () => {
  const win = (id, at) => ({ id, page: at === null ? null : { at } });
  const all = [win('1', 100), win('2', 200), win('3', null)];
  assert.deepEqual(whosePage(all, { current: '1' }), { win: all[1], take: true });
  assert.equal(whosePage(all, { current: '2' }), null, 'it is shown');
  assert.equal(whosePage([win('3', null)], { current: '1' }), null, 'nobody\'s');
});

test('a page that is nobody\'s goes with the tab a link led on in', () => {
  const [a, b] = [{ id: '1', session: 7, page: null }, { id: '2', session: 8, page: null }];
  const tab = { id: '1', session: 7 };
  assert.deepEqual(whosePage([a, b], { current: '2', tab }), { win: a, take: true });
  assert.equal(whosePage([a, b], { current: '1', tab }), null, 'it is shown');
  const own = { ...b, page: { at: 5 } };
  assert.deepEqual(whosePage([a, own], { current: '1', tab }), { win: own, take: true }, 'the page\'s own session before the tab\'s');
  assert.deepEqual(whosePage([a, { ...b, page: { at: 0 } }], { current: '2', tab }), { win: a, take: true }, 'and the tab\'s before one that names it');
  assert.deepEqual(whosePage([a, b], { current: '2', tab, away: new Set(['1']) }), { win: a, take: false });
  const moved = { ...a, id: '3' };
  assert.deepEqual(whosePage([moved, b], { current: '2', tab }), { win: moved, take: true }, 'the session in another window');
  assert.equal(whosePage([{ ...a, session: 9 }, b], { current: '2', tab }), null, 'and not the next session in the old one');
  assert.deepEqual(whosePage([a, b], { current: '2', tab: { id: '1', session: null } }), { win: a, take: true }, 'one that had no prompt yet');
});

test('a session that only names the page, or was given back, is offered', () => {
  const [a, b] = [{ id: '1', page: { at: 0 } }, { id: '2', page: null }];
  assert.deepEqual(whosePage([a, b], { current: '2' }), { win: a, take: false });
  assert.equal(whosePage([a, { ...b, page: { at: 0 } }], { current: '2' }), null, 'the one shown names it too');
  const own = { id: '1', page: { at: 5 } };
  assert.deepEqual(whosePage([own, b], { current: '2', away: new Set(['1']) }), { win: own, take: false });
});

test('a tab is from the page in front, unless Chrome came to the front with it', () => {
  let time = 1000;
  const not = [];
  const from = createOpenedFrom({ now: () => time, notFrom: (id) => not.push(id) });
  const link = { active: true, pendingUrl: 'https://example.com/a' };
  from.focused();
  time += 5000;
  assert.equal(from.created({ ...link, id: 1 }), true, 'a new tab from the page, in front');
  time += 400;
  from.focused(); // later, and nothing to do with it
  assert.deepEqual(not, []);
  time += 5000;
  assert.equal(from.created({ ...link, id: 2 }), true, 'nothing tells yet');
  time += 5;
  from.focused();
  assert.deepEqual(not, [2], 'another app opened it, and Chrome came with it');
  time += 5000;
  from.focused();
  time += 5;
  assert.equal(from.created({ ...link, id: 3 }), false, 'or came just before it');
  assert.equal(from.created({ id: 4, active: false, pendingUrl: link.pendingUrl }), true, 'opened behind the page');
  assert.equal(from.created({ id: 5, active: true }), true, 'opened by the page itself');
  from.focused();
  assert.deepEqual(not, [2]);
});
