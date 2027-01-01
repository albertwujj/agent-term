// Which tabs of a Chrome window go in a group of their session's, and what is to be
// done for it. The groups follow from which session each tab is with, so there is
// nothing to keep but which groups are ours (`records`): an extension cannot mark a
// group, and its number changes when Chrome starts again.
//
// A record is { id, session, title, unnamed, renamed }. A group the user has given another
// name is theirs: the session's tabs go on joining it, and it is never taken apart.
// unnamed: the title is the CLI's name, as the session has none yet.

const NONE = -1; // the groupId of a tab in no group
const LABEL_MAX = 80; // Chrome cuts it to fit, and may take it to the user's other devices

// Chrome's own colors for groups, by hue as the sessions have theirs (OKLCH).
const COLORS = { red: 28, orange: 56, yellow: 84, green: 150, cyan: 207, blue: 259, purple: 305, pink: 350 };
function colorOf(hue) {
  if (!Number.isFinite(hue)) return 'grey';
  const away = (other) => Math.abs(((hue - other) % 360 + 540) % 360 - 180);
  return Object.keys(COLORS).reduce((a, b) => (away(COLORS[b]) < away(COLORS[a]) ? b : a));
}
const labelOf = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim();
// The name of a window's session, for its group: { title, unnamed }.
function nameFor({ tile, title, cli }) {
  const name = labelOf(tile || title);
  return name ? { title: name, unnamed: false } : { title: labelOf(cli), unnamed: true };
}

// Our groups among those there are, by number to a record of the caller's own, which it
// may change and then find to differ from the kept one. One whose number is new is
// known by its name, as after Chrome was started again. The CLI's name tells nothing:
// another session's group can have it, or one of the user's own.
function recognize(groups, records) {
  const ours = new Map();
  for (const { id, title } of groups) {
    const record = records.find((one) => one.id === id);
    if (record) ours.set(id, record.title === title ? { ...record } : { ...record, title, renamed: true });
    else {
      const named = title && records.find((one) => one.title === title && !one.unnamed);
      if (named) ours.set(id, { ...named, id });
    }
  }
  return ours;
}

// here: the window with the panel, where groups are made; in others they are only
// kept right. sessionOf(tab): the session it is with, or null. state(session):
// 'live', 'gone', or 'missing' for one that may come back, whose group stays.
function planGroups({ tabs, here, ours, sessionOf, state }) {
  const plan = { ungroup: [], join: [] };
  const free = tabs.filter((tab) => !tab.pinned && (tab.groupId === NONE || ours.has(tab.groupId)));
  for (const window of new Set(free.map((tab) => tab.windowId))) {
    const inWindow = free.filter((tab) => tab.windowId === window);
    const groupOf = (session) => {
      const tab = inWindow.find(({ groupId }) => ours.has(groupId) && ours.get(groupId).session === session);
      return tab ? tab.groupId : null;
    };
    const joining = new Set();
    const members = new Map(); // by session
    for (const tab of inWindow) {
      const session = sessionOf(tab);
      if (session === null || state(session) !== 'live') continue;
      members.set(session, [...(members.get(session) || []), tab]);
    }
    for (const [session, its] of members) {
      const group = groupOf(session);
      if (group === null && window !== here) continue;
      const joins = its.filter((tab) => group === null || tab.groupId !== group).map(({ id }) => id);
      if (joins.length) plan.join.push({ session, group, tabs: joins });
      for (const { id } of its) joining.add(id);
    }
    for (const tab of inWindow) {
      const record = ours.get(tab.groupId);
      if (!record || record.renamed || joining.has(tab.id) || state(record.session) === 'missing') continue;
      plan.ungroup.push(tab.id);
    }
  }
  return plan;
}

// Where a new tab of the session goes among the window's: next to the one in front, or
// if that is another session's, to its own session's last, and in no other's group.
function indexFor({ tabs, front, session, ours, sessionOf }) {
  if (!front) return -1;
  const its = session === null ? [] : tabs.filter((tab) => !tab.pinned && sessionOf(tab) === session);
  if (its.length && !its.includes(front)) return its[its.length - 1].index + 1;
  if (!its.length && ours.has(front.groupId)) return tabs.filter(({ groupId }) => groupId === front.groupId).pop().index + 1;
  return front.index + 1;
}

module.exports = { NONE, colorOf, indexFor, nameFor, planGroups, recognize };
