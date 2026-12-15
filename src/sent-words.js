// The user's own words in a comment send, which the prompt capture takes in
// place of what the CLI is sent (prompt-capture.js, handleSend).
//
// A Send from a document or a review reaches the agent as a pointer in the
// host's wording ("My edits on markdown document: …"), and a terminal
// comment as an envelope around the output it quotes. The words the user
// wrote stay in the store, or inside the envelope. A session whose prompts
// are all sends was named by nothing, so the window, the taskbar or Dock,
// the picker and the phone had no name for it. The session's name is the
// user's (session-identity.js), so a send counts as a prompt of their words:
// the first comment, reply or edit note it hands over. An edit with no note
// gives its passage as it reads after the edit, the next best account of
// what the session is about.

const { parseEditEnvelope } = require('./edit-marks');

function isUserMessage(m) {
  return !!m && (m.author || 'user') === 'user';
}

// A user message not yet handed to the agent: what a send is about to hand
// over (thread-drafts.js, stampSend).
function isUnsent(m) {
  return isUserMessage(m) && !Number.isFinite(m.turn);
}

function collapse(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

// The passage an [Edit] envelope describes, as it reads after the edit:
// struck text gone, inserted text in, the heading marker dropped.
function editResultText(body) {
  const parsed = parseEditEnvelope(body);
  if (!parsed) return '';
  const text = parsed.kind === 'merged'
    ? parsed.segments.filter((s) => s.kind !== 'del').map((s) => s.text).join('')
    : parsed.rows.filter((r) => r.sign !== 'old').map((r) => r.text).join('\n');
  return collapse(text.replace(/^\s*#{1,6} /, ''));
}

// threads: the threads a send hands over, in the order it hands them. The
// first unsent message in words wins; failing that, the first edit's passage.
function threadSendWords(threads) {
  let edited = '';
  for (const t of threads || []) {
    for (const m of (t && t.messages) || []) {
      if (!isUnsent(m)) continue;
      const body = String(m.body || '').trim();
      if (!body) continue;
      if (parseEditEnvelope(body)) {
        if (!edited) edited = editResultText(body);
        continue;
      }
      return body;
    }
  }
  return edited;
}

// A terminal comment batch (terminal-annotations.js): the words of its first
// [Comment…] block.
function terminalCommentWords(message) {
  const m = /^\[Comment(?: [^\]\n]*)?\]\n([\s\S]*?)\n\[\/Comment\]$/m.exec(String(message || ''));
  return m ? m[1].trim() : '';
}

module.exports = { threadSendWords, terminalCommentWords, editResultText };
