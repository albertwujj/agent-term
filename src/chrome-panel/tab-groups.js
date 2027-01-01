// A session's tabs in a Chrome tab group, under the session's name and in its color, as
// on its taskbar button. What goes where is in panel/group-plan.js; this
// looks at the tabs after each change, and does it.
//
// The tabs as they were left (`placed`) tell what the user did since: a tab they put
// in a group is that session's from then on, and one they took out is not any more.
//
// Chrome keeps a copy of every group, and deletes it with a group that is taken apart,
// though not with one whose window closes or that is open when Chrome quits. So a
// group whose session has ended, or whose window was hidden, is taken apart, and its tabs
// stay.

import { NONE, colorOf, indexFor, nameFor, planGroups, recognize } from '../panel/group-plan';

const LOOK_MS = 400; // after the last change; longer than it takes to know a link from another app (panel/opened-from.js)
const AGAIN_MS = 1000; // Chrome lets no tab be moved while the user drags one
const GONE_MS = 60000; // a session that goes on in another window, as on newer code, is back by then
const MOST = 60; // the records kept

// sessionOf(tab): the session a tab is with, or null. windows(): what AgentTerm's
// windows last said, or null before that. keep(tab, session): the tab is with it,
// as its group says. put(tab, session): and the user has just made it so. drop(tab):
// they have made it no session's.
// ask(): have the windows say again who they are.
export function createTabGroups({ sessionOf, windows, keep, put, drop, ask }) {
  let records = [];
  let out = new Map(); // by tab, the session it was taken from
  let savedOut = '';
  let placed = new Map(); // by tab, { group, window, session } as it was left
  let ready = false;
  let stopped = false;
  let timer = 0;
  let asking = 0;
  let running = null;
  const missing = new Map(); // by session, since when no window has it

  const look = () => Promise.all([chrome.tabs.query({ windowType: 'normal' }), chrome.tabGroups.query({})]);
  function note(tabs, ours) {
    placed = new Map(tabs.map(({ id, groupId, windowId }) => [id, {
      group: groupId, window: windowId, session: ours.has(groupId) ? ours.get(groupId).session : null,
    }]));
  }
  function save(ours) {
    const its = [...ours.values()];
    const before = records.filter((one) => !its.some(({ id, session, title }) => id === one.id || (session === one.session && title === one.title)));
    const now = [...before, ...its.map((one) => ({ ...one }))].slice(-MOST);
    if (JSON.stringify(now) !== JSON.stringify(records)) chrome.storage.local.set({ groups: now });
    records = now;
    const taken = JSON.stringify([...out]);
    if (taken !== savedOut) chrome.storage.session.set({ out: [...out] });
    savedOut = taken;
  }

  function state(session) {
    const win = windows().find((one) => one.session === session);
    if (win) return win.inSight ? 'live' : 'gone';
    return Date.now() - missing.get(session) >= GONE_MS ? 'gone' : 'missing';
  }
  const nameOf = (session) => {
    const win = windows().find((one) => one.session === session);
    return win ? nameFor(win) : { title: '' };
  };
  function noteMissing(ours) {
    const its = new Set([...ours.values()].filter(({ renamed }) => !renamed).map(({ session }) => session));
    for (const session of missing.keys()) if (!its.has(session)) missing.delete(session);
    for (const session of its) {
      if (windows().some((win) => win.session === session)) missing.delete(session);
      else if (!missing.has(session)) missing.set(session, Date.now());
    }
    clearTimeout(asking);
    const waits = [...missing.values()].map((since) => since + GONE_MS - Date.now()).filter((ms) => ms > 0);
    if (waits.length) asking = setTimeout(ask, Math.min(...waits) + 50);
  }

  async function arrange() {
    const [tabs, groups] = await look();
    const ours = recognize(groups, records);
    const given = [];
    const taken = [];
    for (const tab of tabs) {
      const was = placed.get(tab.id);
      const into = ours.get(tab.groupId);
      if (was && was.group === tab.groupId) continue;
      if (into && !was) { if (sessionOf(tab) === null) keep(tab, into.session); }
      else if (into) { if (was.session !== into.session) given.push([tab, into.session]); }
      else if (was && was.session !== null && was.window === tab.windowId && tab.groupId === NONE && !tab.pinned) taken.push(tab);
    }
    // It may only be passing over a group, on its way: Chrome refuses this until it is dropped.
    const [moved] = [...given.map(([tab]) => tab), ...taken];
    if (moved) await chrome.tabs.move(moved.id, { index: moved.index });
    for (const { id } of taken) { out.set(id, placed.get(id).session); drop(id); }
    for (const [tab, session] of given) put(tab, session);
    const there = new Set(tabs.map(({ id }) => id));
    for (const id of out.keys()) if (!there.has(id)) out.delete(id);

    noteMissing(ours);
    const here = (await chrome.windows.getCurrent()).id;
    const plan = planGroups({ tabs, here, ours, sessionOf, state });
    if (plan.ungroup.length) await chrome.tabs.ungroup(plan.ungroup);
    for (const { session, group, tabs: tabIds } of plan.join) {
      if (group !== null) await chrome.tabs.group({ groupId: group, tabIds });
      else if (nameOf(session).title) {
        const id = await chrome.tabs.group({ tabIds, createProperties: { windowId: here } });
        ours.set(id, { id, session, title: '' });
        save(ours); // known as ours, should the panel close before it has its name
      }
    }
    for (const record of ours.values()) { // a new one, or one whose session's prompt was replaced
      const { title, unnamed } = nameOf(record.session);
      if (record.renamed || !title) continue;
      if (title === record.title) { record.unnamed = unnamed; continue; } // the user may say just that
      const { hue } = windows().find((win) => win.session === record.session);
      await chrome.tabGroups.update(record.id, { title, ...(record.title ? {} : { color: colorOf(hue) }) })
        .then(() => { Object.assign(record, { title, unnamed }); }, () => {}); // it may be gone just now
    }
    save(ours);
    note((await look())[0], ours);
  }

  function soon(ms = LOOK_MS) {
    clearTimeout(timer);
    if (ready && !stopped) timer = setTimeout(run, ms);
  }
  async function run() {
    if (running) { await running; soon(); return; }
    if (stopped || !windows()) return;
    running = arrange().catch((error) => {
      if (/drag/i.test(error.message)) soon(AGAIN_MS);
      else console.warn('[groups]', error);
    });
    await running;
    running = null;
  }

  chrome.tabs.onUpdated.addListener((id, change) => { if ('groupId' in change || 'pinned' in change || change.url) soon(); });
  for (const event of [chrome.tabs.onCreated, chrome.tabs.onRemoved, chrome.tabs.onAttached, chrome.tabGroups.onUpdated]) event.addListener(() => soon());

  return {
    soon,
    // Which session the tabs in our groups are with, for a panel that has just opened.
    async start() {
      const [{ groups = [] }, { out: taken = [] }] = await Promise.all([chrome.storage.local.get('groups'), chrome.storage.session.get('out')]);
      records = groups;
      out = new Map(taken);
      savedOut = JSON.stringify(taken);
      const [tabs, there] = await look();
      const ours = recognize(there, records);
      for (const tab of tabs) if (ours.has(tab.groupId) && sessionOf(tab) === null) keep(tab, ours.get(tab.groupId).session);
      note(tabs, ours);
      ready = true;
      soon();
    },
    // For a tab the panel opens, so that it does not have to move to its group.
    async indexFor(session, tabs, front) {
      return indexFor({ tabs, front, session, sessionOf, ours: recognize(await chrome.tabGroups.query({}), records) });
    },
    // The session the user took a tab from, or null; and it is with it again.
    outOf: (id) => out.get(id) ?? null,
    back(id, session) { if (session !== null && out.get(id) === session) out.delete(id); },
    // A tab the panel itself moves is not one the user did.
    moving(id) { placed.delete(id); },
    stop() { stopped = true; clearTimeout(timer); clearTimeout(asking); },
  };
}
