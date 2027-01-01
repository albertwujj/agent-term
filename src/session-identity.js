// The session's identity text: the user's own words in the first prompt that
// has some, and, when those are short, the next one or two prompts' joined on.
//
// Their own words are what they typed or said, from the first word on: a paste or
// an @ reference is not in the name when it comes first, and is when it comes
// after (prompt-capture.js, rule 6). The page a session was started on is never in
// it, and is kept for the picker's search (panel/pages.js). A prompt with none of
// their words still makes the session one to find and resume, and leaves it
// without a name: `named` is false and the text is that prompt as it is, for the
// picker and the window's bar to show in grey. Every other place has the CLI's name.
//
// The identity drives the taskbar icon letters and the Dock tile, the window
// title, the chrome bar, the picker's first line, and the thumbnail header.
// A first prompt of a few words ("generate more") names none of that well,
// and the prompt after it usually does. So a short first prompt takes the
// next one, and the one after, until the text reaches IDENTITY_MIN_LEN or
// IDENTITY_MAX_PROMPTS have joined. The first prompt stays in front, so the
// icon letters (the first characters of the name) never change; only
// the rest grows, once or twice, early in the session.
//
// A prompt later than IDENTITY_WINDOW_MS after the first of them never joins: a
// session resumed from the picker a day later keeps the label the user
// picked it by. The window is generous because the gap between a short
// first prompt and its follow-up is usually the agent's run.
//
// One rule for both sides: the fold in sessions-log.js (what the picker
// and a resume read) and the live window's own state in main.js build the
// identity from the same prompts with this function, so they agree.

const IDENTITY_MIN_LEN = 24;
const IDENTITY_MAX_PROMPTS = 3;
const IDENTITY_WINDOW_MS = 30 * 60 * 1000;
const IDENTITY_SEPARATOR = ' · ';

// prompts: [{ prompt, t, start }] in chronological order — every prompt of the
// session, or as many as the caller kept before the identity was complete.
// start: where the user's words begin in it, -1 where it has none, left out
// where they begin it.
// Returns { text, prompts, complete, named }: the identity text, the prompts
// it is built from, whether a later prompt can still change it, and whether it
// is the user's words. A caller holding an incomplete identity keeps feeding
// prompts; one holding a complete identity can stop.
function identityFromPrompts(prompts) {
  const parts = [];
  let text = '';
  let standIn = null;
  for (const p of prompts || []) {
    if (!p || typeof p.prompt !== 'string' || !p.prompt) continue;
    if (p.start < 0) {
      standIn = standIn || p;
      continue;
    }
    if (parts.length > 0 && (isSettled(text, parts) || (p.t || 0) - parts[0].t > IDENTITY_WINDOW_MS)) {
      // This prompt does not join, and no later one can: later prompts
      // are later still.
      return { text, prompts: parts, complete: true, named: true };
    }
    parts.push({ prompt: p.prompt, t: p.t || 0, ...(p.start ? { start: p.start } : {}) });
    text = parts.map(x => x.prompt.slice(x.start || 0)).join(IDENTITY_SEPARATOR);
  }
  if (!parts.length && standIn) return { text: standIn.prompt, prompts: [standIn], complete: false, named: false };
  return { text, prompts: parts, complete: isSettled(text, parts), named: parts.length > 0 };
}

function isSettled(text, parts) {
  return text.length >= IDENTITY_MIN_LEN || parts.length >= IDENTITY_MAX_PROMPTS;
}

module.exports = {
  identityFromPrompts,
  IDENTITY_MIN_LEN,
  IDENTITY_MAX_PROMPTS,
  IDENTITY_WINDOW_MS,
  IDENTITY_SEPARATOR,
};
