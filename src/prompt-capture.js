// User-prompt capture state machine.
//
// Consumes raw bytes the user sends to the PTY (via the pty-input IPC channel)
// and yields each user prompt typed/pasted into the AI CLI. The first prompt
// becomes the session's identity (icon letters, title); follow-up prompts
// feed the activity timeline rendered into the iconic thumbnail.
//
// Capture rules:
//   1. Bracketed paste (\x1b[200~ ... \x1b[201~) -> ordinary inner content is
//      inserted at the caret and flagged as `hadPaste`. Capture
//      still waits for Enter, so erases / continued typing after the
//      paste are reflected in the captured prompt. `hadPaste` lets the
//      Enter path bypass the slash-prefix and MIN_TYPED_PROMPT_LEN
//      filters (pastes are deliberate content; short / slash-prefixed
//      pastes are still prompts). A classifyPaste callback may instead name
//      a generated clipboard-image path as an attachment, whether xterm emits
//      it inside bracketed-paste markers or raw because the foreground CLI
//      has not enabled that mode. That path still reaches the PTY, but is a
//      zero-width attachment in captured prompt text and is returned
//      separately to onPrompt.
//   2. Otherwise: wait for the OSC-title-arrival "cliStarted" signal (delivered
//      via notifyCliStarted()). Before cliStarted, every Enter discards the
//      buffer (it's a shell command like `claude` or `cd ~/repo`).
//   3. After cliStarted: an Enter is captured ONLY if all hold:
//        - textual buffer is non-empty after trim, or an image is attached
//        - `hadPaste` OR (buffer does NOT start with "/" AND trimmed
//          length >= MIN_TYPED_PROMPT_LEN AND it is not the pick in the
//          CLI's resume dialog). Ordinary text pastes bypass every filter;
//          an image-only submission receives the short identity "Image";
//          otherwise
//          we drop slash-commands (/resume, /help, /clear) and one-key or
//          one-word answers (y, 1, ok, yes).
//      A bare typed @name is a mention-picker query, also skipped. Its
//      acceptance Enter is not the prompt submission. Explicit paths
//      (@dir/file, @file.md), prose containing mentions, and pastes still
//      count. A renderer snapshot can recover the completed @ token on
//      the later submission, but only on the same prompt row as its
//      typed query (prompt-completion.js). A Tab accepts a completion
//      without clearing the line, so the query it handed over stays in
//      these bytes: when the snapshot cannot name what replaced it, that
//      query is dropped rather than submitted fused to the word typed
//      after it. Suggestions/output never seed a separate collection of
//      session files.
//      A typed "/resume" opens the CLI's resume dialog, where the user may
//      type a search filter and then presses Enter to pick. That Enter is
//      the pick, never a prompt, whatever the filter's length, so it is
//      skipped; a bare Esc or Ctrl+C closes the dialog instead and puts
//      the next Enter back at the input line. Only /resume gets this: the
//      other dialogs are navigated with arrows (an empty Enter), and the
//      Enter after an inline command (/clear, /compact, /cost) is the next
//      prompt, which may well be short ("generate more").
//      An Enter that fails the predicate is silently skipped, the next
//      real input is still capturable.
//   4. Editing: track the caret for Left/Right, Home/End, word movement,
//      and their readline control-key equivalents. Typing, paste,
//      Backspace/Delete and Ctrl+U/W/K edit at that caret, so a prefix
//      inserted after the rest of a prompt still appears first. Other
//      escape sequences are stripped; history and vertical navigation
//      cannot reconstruct text that never passed through this capture.
//   5. A comment send (a document's, a review's, the terminal's) reaches the
//      CLI from the main process, as a pointer in the host's wording, not as
//      keystrokes. handleSend takes the user's own words in its place, so a
//      session worked through sends is named for what the user said.
//   6. A prompt is reported with the place in it where the user's own words
//      begin: the first word with a letter or a number that they typed. What
//      is in front of it, a paste or an @ reference, is the prompt's and not
//      the name's (session-identity.js). What comes after it counts, pasted or
//      not. The line of a web page that a session is started on (page-launch.js)
//      is in front of it as well.
//   7. A newline in the composer is not a submit: a backslash before Enter,
//      a bare LF (Ctrl+J), or Esc and Enter in one (Option+Enter). Codex
//      submits on the first of these, backslash and all (0.180.0), which
//      backslashEnds says. At a shell they are left as they were.
//
// Tradeoff of MIN_TYPED_PROMPT_LEN: a typed line this short is taken for a
// dialog answer, so a two- or three-letter prompt ("why", "go") is skipped
// and the next one becomes the identity. Anything with a word and a bit
// more clears it. The floor used to be 15, meant to catch the resume
// dialog's filter strings; it caught "generate more" instead, and the
// session's identity became the prompt after it. The pick is now
// recognised by what precedes it (rule 3), not by its length.
// The old floor also happened to drop short @-completion queries. Keep
// that filter separate so lowering the floor does not name a session
// after a query such as "@pr-rev". Without a matching rendered prompt,
// a bare extensionless mention on its own remains ambiguous; paste it or
// use an explicit path to capture it.
//
// State machine outputs are pushed through an onPrompt callback. The machine
// keeps capturing across prompts so timelines stay current. Call markLocked()
// to suspend further capture (used by tests / shutdown paths).
//
// All bytes are tracked as JS strings (the PTY layer hands us strings already).

const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const MIN_TYPED_PROMPT_LEN = 4;   // chars; below this a typed line is a dialog answer, not a prompt
const {
  beginMentionCompletion, recoverMentionCompletion, mentionTokenAt, dropUnrecoveredMentions,
} = require('./prompt-completion');

function isPrintable(charCode) {
  // printable ASCII + extended (Latin-1, common for AI CLI prompts).
  // Exclude DEL (127), C0 (<32), and stray C1 control codes.
  return (charCode >= 32 && charCode < 127) || charCode > 159;
}

// The slash command that opens the CLI's resume dialog: "/resume" alone or
// with arguments. Every supported CLI (claude, codex, agent, copilot) names
// it so.
function isResumeCommand(trimmed) {
  return /^\/resume(\s|$)/.test(trimmed);
}

// onResumeCommand: the user submitted /resume — the CLI is about to reprint a
// past conversation.
function createPromptCapture({ onPrompt, onShellCommand, onResumeCommand, classifyPaste, backslashEnds = () => false } = {}) {
  let cliStarted = false;
  let locked = false;
  let buf = '';
  // Where each of buf's UTF-16 units is from, for rule 6: '1' typed, '0' put in,
  // '2' an @ query that a Tab handed to the picker.
  let typed = '';
  let cursor = 0; // UTF-16 offset in buf; movement respects surrogate pairs
  let inPaste = false;
  let pasteBuf = '';
  // True when buf contains content from a bracketed paste. Lets the
  // Enter path bypass MIN_TYPED_PROMPT_LEN and the slash-prefix filter,
  // since paste content is deliberate regardless of length.
  let hadPaste = false;
  // True between a typed /resume and the Enter that picks in the dialog it
  // opened (or the Esc / Ctrl+C that closes it). Nothing typed in between
  // is a prompt: it is the dialog's search filter.
  let inResumeDialog = false;
  let mentionCompletion = null;
  // The @ queries a Tab handed to the picker, oldest first. A Tab accepts a
  // completion without clearing the line, so these bytes stay in the buffer
  // while the CLI shows the path it put in their place. Kept even when no
  // anchor row could be read, since the expansion happens either way.
  let tabbedMentions = [];
  // Clipboard images reach the PTY as generated temporary paths, but they are
  // attachments rather than prompt prose. Keep them as zero-width objects in
  // the capture model: the CLI still receives the path unchanged, while the
  // identity text and @-completion logic see only what the user wrote around
  // it. `heldAttachments` survives an Enter used to accept an @ completion;
  // that Enter resets the typed bytes but does not submit the composer.
  let attachments = [];
  let heldAttachments = [];

  function emitShellCommand(text) {
    if (typeof onShellCommand !== 'function') return;
    if (locked) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    onShellCommand(trimmed);
  }

  function reset() {
    buf = '';
    typed = '';
    cursor = 0;
    hadPaste = false;
    mentionCompletion = null;
    tabbedMentions = [];
    attachments = [];
    heldAttachments = [];
  }

  function insert(text, byUser = true) {
    for (const item of attachments) {
      if (item.at > cursor) item.at += text.length;
    }
    buf = buf.slice(0, cursor) + text + buf.slice(cursor);
    typed = typed.slice(0, cursor) + (byUser ? '1' : '0').repeat(text.length) + typed.slice(cursor);
    cursor += text.length;
  }

  function erase(start, end) {
    const removed = Math.max(0, end - start);
    for (const item of attachments) {
      if (item.at >= end) item.at -= removed;
      else if (item.at > start) item.at = start;
    }
    buf = buf.slice(0, start) + buf.slice(end);
    typed = typed.slice(0, start) + typed.slice(end);
    cursor = start;
    mentionCompletion = null;
    if (!buf.length) hadPaste = false;
  }

  function removeAttachmentAtCaret() {
    for (let i = attachments.length - 1; i >= 0; i--) {
      if (attachments[i].at !== cursor) continue;
      attachments.splice(i, 1);
      mentionCompletion = null;
      return true;
    }
    return false;
  }

  function removeAttachmentsInRange(start, end) {
    attachments = attachments.filter(item => item.at < start || item.at > end);
  }

  // Remove zero-width attachment slots from the identity text. When text was
  // typed on both sides without whitespace, the attachment itself is the
  // semantic boundary, so join those sides with one space. A leading image —
  // the clipboard flow's common case — contributes no leading whitespace.
  function promptText() {
    if (!attachments.length) return buf;
    const points = [...new Set(attachments.map(item => item.at))]
      .filter(at => at >= 0 && at <= buf.length)
      .sort((a, b) => a - b);
    let text = '';
    let from = 0;
    for (const at of points) {
      const left = buf.slice(from, at);
      const right = buf.slice(at);
      text += left;
      if (text && right && !/\s$/.test(text) && !/^\s/.test(right)) text += ' ';
      from = at;
    }
    return text + buf.slice(from);
  }

  // Where the user's own words begin in `text`, the prompt as it is submitted;
  // -1 when it has none. In front of them `text` can differ from buf: a space
  // beside an attachment, an @ query that became a path or went. What was
  // pasted there is in both, so the word is looked for past that.
  function wordsStart(text) {
    for (const token of buf.matchAll(/\S+/g)) {
      const end = token.index + token[0].length;
      const at = typed.indexOf('1', token.index);
      if (at < 0) return -1;
      if (at >= end) continue;
      const word = buf.slice(at, end);
      const own = [...word.matchAll(/[\p{L}\p{N}]/gu)].some(({ index }) => typed[at + index] === '1');
      if (!own || word.startsWith('@')) continue;
      const pasted = typed.slice(0, at).replace(/[^0]/g, '').length;
      const first = text.indexOf(word, pasted);
      for (let i = first; i >= 0; i = text.indexOf(word, i + 1)) {
        if (i === 0 || /\s/.test(text[i - 1])) return i;
      }
      return Math.max(first, 0);
    }
    return -1;
  }

  function allAttachments() {
    return [
      ...heldAttachments,
      ...attachments.map(({ at: _at, ...item }) => ({ ...item })),
    ];
  }

  function classifiedAttachment(content) {
    if (!content || typeof classifyPaste !== 'function') return null;
    let classified = null;
    try { classified = classifyPaste(content); } catch {}
    return classified && classified.kind === 'image' && classified.path
      ? classified : null;
  }

  function previousChar(at) {
    if (at === 0) return 0;
    return at > 1 && /[\uDC00-\uDFFF]/.test(buf[at - 1]) && /[\uD800-\uDBFF]/.test(buf[at - 2])
      ? at - 2 : at - 1;
  }

  function nextChar(at) {
    return Math.min(buf.length, at + (buf.codePointAt(at) > 0xffff ? 2 : 1));
  }

  function previousWord(at) {
    while (at > 0 && /\s/.test(buf[at - 1])) at = previousChar(at);
    while (at > 0 && !/\s/.test(buf[at - 1])) at = previousChar(at);
    return at;
  }

  function nextWord(at) {
    while (at < buf.length && /\s/.test(buf[at])) at = nextChar(at);
    while (at < buf.length && !/\s/.test(buf[at])) at = nextChar(at);
    return at;
  }

  function lineStart() { return cursor > 0 ? buf.lastIndexOf('\n', cursor - 1) + 1 : 0; }
  function lineEnd() {
    const end = buf.indexOf('\n', cursor);
    return end < 0 ? buf.length : end;
  }

  function move(direction, count = 1, byWord = false) {
    const step = direction < 0
      ? (byWord ? previousWord : previousChar) : (byWord ? nextWord : nextChar);
    // Clamp counts from escape parameters to the largest useful movement.
    for (let n = 0; n < Math.min(count, buf.length); n++) cursor = step(cursor);
  }

  function editEscape(sequence) {
    const csi = /^\x1b\[([0-9;]*)([CDHF~])$/.exec(sequence);
    const ss3 = /^\x1bO([CDHF])$/.exec(sequence);
    if (sequence === '\x1bb') cursor = previousWord(cursor);
    else if (sequence === '\x1bf') cursor = nextWord(cursor);
    else if (csi || ss3) {
      const params = csi ? csi[1].split(';').map(Number) : [];
      const key = csi ? csi[2] : ss3[1];
      const byWord = params[1] === 3 || params[1] === 5; // Alt / Ctrl
      if (key === 'D') move(-1, params[0] || 1, byWord);
      else if (key === 'C') move(1, params[0] || 1, byWord);
      else if (key === 'H' || (key === '~' && [1, 7].includes(params[0]))) cursor = lineStart();
      else if (key === 'F' || (key === '~' && [4, 8].includes(params[0]))) cursor = lineEnd();
      else if (key === '~' && params[0] === 3) {
        if (!removeAttachmentAtCaret()) erase(cursor, nextChar(cursor));
      }
    }
  }

  // `mentions` reports what the @-completion path did with this prompt, for
  // the log: null unless a Tab handed a query to the picker. The last thing
  // reported is where the user's own words begin (rule 6).
  function emit(text, mentions = null, promptAttachments = []) {
    if (locked) return;
    const trimmed = text.replace(/\r/g, '').trimEnd();
    if (trimmed.length === 0) return;
    const start = wordsStart(trimmed);
    reset();
    pasteBuf = '';
    inPaste = false;
    if (typeof onPrompt === 'function') onPrompt(trimmed, mentions, promptAttachments, start);
  }

  // Whether what is typed goes to the CLI's prompt.
  const atComposer = () => cliStarted && !inResumeDialog;

  function notifyCliStarted() {
    cliStarted = true;
  }

  // Best-effort: skip a CSI sequence (ESC [ ... final-byte). Returns the index
  // just past the consumed bytes. If the sequence is incomplete in this chunk
  // (e.g., just "\x1b" at the end), we drop the partial bytes — input chunks
  // are typically aligned at sequence boundaries from xterm/keyboard.
  function skipEscapeSequence(data, i) {
    // i points at ESC. Look at next char.
    if (i + 1 >= data.length) return data.length;
    const next = data.charCodeAt(i + 1);
    // CSI: ESC [
    if (next === 0x5b /* [ */) {
      let j = i + 2;
      // Param/intermediate bytes 0x30-0x3F, 0x20-0x2F. Final byte 0x40-0x7E.
      while (j < data.length) {
        const c = data.charCodeAt(j);
        if (c >= 0x40 && c <= 0x7e) return j + 1;
        j++;
      }
      return data.length;
    }
    // Application-mode arrows/Home/End use SS3 (ESC O final-byte).
    if (next === 0x4f /* O */) return Math.min(i + 3, data.length);
    // OSC: ESC ] ... ST (BEL or ESC \). Drop entire OSC.
    if (next === 0x5d /* ] */) {
      let j = i + 2;
      while (j < data.length) {
        if (data.charCodeAt(j) === 0x07) return j + 1;
        if (data.charCodeAt(j) === 0x1b && data.charCodeAt(j + 1) === 0x5c) return j + 2;
        j++;
      }
      return data.length;
    }
    // Other escape: skip the next byte.
    return i + 2;
  }

  function handleInput(data, promptSnapshot = null) {
    if (locked || typeof data !== 'string') return;

    // xterm uses bracketed paste only after the foreground application opts
    // into it. Shells and small test CLIs can therefore emit the exact saved
    // image path as one raw input chunk. Provenance is still strict: main's
    // classifier accepts only a path just created by save-clipboard-image.
    if (!inPaste && !data.includes(PASTE_START) && !data.includes(PASTE_END)) {
      const classified = classifiedAttachment(data);
      if (classified) {
        attachments.push({ ...classified, at: cursor });
        return;
      }
    }

    let i = 0;
    while (i < data.length) {
      // Bracketed paste boundaries.
      if (!inPaste && data.startsWith(PASTE_START, i)) {
        inPaste = true;
        pasteBuf = '';
        i += PASTE_START.length;
        continue;
      }
      if (inPaste && data.startsWith(PASTE_END, i)) {
        inPaste = false;
        const content = pasteBuf;
        pasteBuf = '';
        i += PASTE_END.length;
        // Insert paste into the typed buffer and wait for Enter. This is
        // what lets continued editing after the paste (erase + retype,
        // Ctrl+U, append more text) take effect — otherwise we'd capture
        // a snapshot the user later modifies. hadPaste flags the buffer
        // so the Enter path still bypasses MIN_TYPED_PROMPT_LEN and
        // slash-prefix filters: paste content is intentional prompt
        // material regardless of length or leading character.
        if (content.length > 0) {
          const classified = classifiedAttachment(content);
          if (classified) {
            attachments.push({ ...classified, at: cursor });
          } else {
            insert(content.replace(/\r\n?/g, '\n'), false); // xterm pastes a newline as CR
            hadPaste = true;
          }
        }
        continue;
      }
      if (inPaste) {
        pasteBuf += data[i];
        i++;
        continue;
      }

      const ch = data[i];
      const code = data.charCodeAt(i);

      // Escape sequence: skip. A bare Esc (the key itself, nothing after it
      // in the chunk) closes whatever dialog is up; the next Enter is back
      // at the input line.
      if (ch === ESC) {
        // Moving the caret invalidates the remembered completion's position.
        // Resume-dialog navigation is unchanged.
        if (/^\x1b(?:\[[0-9;]*[ABCDHF]|\[(?:1|3|4|7|8)(?:;[0-9]+)?~|O[ABCDHF]|[bf])/.test(data.slice(i))) {
          mentionCompletion = null;
        }
        if (i + 1 >= data.length) {
          inResumeDialog = false;
          mentionCompletion = null;
        }
        const end = skipEscapeSequence(data, i);
        if (atComposer() && /^\x1b[\r\n]$/.test(data.slice(i, end))) insert('\n');
        else editEscape(data.slice(i, end));
        i = end;
        continue;
      }

      // Enter / submit (\r is the dominant submit byte from PTY).
      if (ch === '\r' || ch === '\n') {
        // A newline in the composer (rule 7).
        if (atComposer() && (ch === '\n' || (buf[cursor - 1] === '\\' && !backslashEnds()))) {
          if (ch === '\r') erase(cursor - 1, cursor);
          insert('\n');
          i++;
          continue;
        }
        if (ch === '\r' && data[i + 1] === '\n') i++; // CRLF is one Enter
        let submittedText = promptText();
        const promptAttachments = allAttachments();
        const hasAttachments = promptAttachments.length > 0;
        const bareQuery = /^@[\w-]+$/u.test(submittedText.trim());
        const tabCompletedQuery = mentionCompletion?.typedPrefix === submittedText && submittedText.length > 0;
        const recovered = cliStarted && !inResumeDialog
          ? recoverMentionCompletion(submittedText, mentionCompletion, promptSnapshot) : null;
        let mentions = tabbedMentions.length ? { recovered: recovered !== null, dropped: [] } : null;
        if (recovered !== null) submittedText = recovered;
        else if (cliStarted && !inResumeDialog) {
          // No path to put in their place: drop the queries a Tab left behind
          // rather than submit them fused to the words typed after them.
          const cleaned = dropUnrecoveredMentions(
            submittedText, tabbedMentions, promptSnapshot, mentionCompletion,
          );
          submittedText = cleaned.text;
          if (mentions) mentions.dropped = cleaned.dropped;
        }
        const trimmed = submittedText.trim();
        // The Enter after a typed /resume is the pick in the resume dialog,
        // with the search filter (of any length) in the buffer, or nothing
        // when the user arrowed to it. Never a prompt.
        if (cliStarted && inResumeDialog) {
          inResumeDialog = false;
          reset();
          i++;
          continue;
        }
        if (cliStarted && (trimmed.length > 0 || hasAttachments)) {
          // Pastes bypass the slash/length filters since paste content
          // is deliberate (e.g. "/path/to/file" pasted as part of a
          // question, or a short pasted command). Typed-only buffers
          // still get filtered: slash-commands are meta-commands, and a
          // line of a few characters is a dialog answer.
          if (!hadPaste && trimmed.startsWith('/')) {
            if (isResumeCommand(trimmed)) {
              inResumeDialog = true;
              if (typeof onResumeCommand === 'function') onResumeCommand();
            }
            reset();
            i++;
            continue;
          }
          if (!hadPaste && bareQuery && !(tabCompletedQuery && recovered !== null)) {
            const completion = beginMentionCompletion(
              submittedText, promptSnapshot, false, { allowLeadingContent: hasAttachments },
            );
            const keepAttachments = promptAttachments;
            reset();
            heldAttachments = keepAttachments;
            mentionCompletion = completion;
            i++;
            continue;
          }
          if (!hadPaste && !hasAttachments && trimmed.length < MIN_TYPED_PROMPT_LEN) {
            reset();
            i++;
            continue;
          }
          emit(trimmed.length > 0 ? submittedText : 'Image', mentions, promptAttachments);
          return;
        }
        // Pre-cliStarted Enter with content = a shell command. Surface it so
        // the wiring layer can detect AI-CLI invocations (claude, codex, etc.).
        // Pasted text belongs to that line too (e.g. a pasted --resume id).
        if (!cliStarted && trimmed.length > 0) {
          emitShellCommand(trimmed);
        }
        reset();
        i++;
        continue;
      }

      // Backspace / DEL: remove the character before the caret. Once the buffer
      // is fully erased the hadPaste flag is cleared too — anything the
      // user types from here on is "typed", subject to the normal
      // length/slash filters.
      if (code === 0x08 || code === 0x7f) {
        if (!removeAttachmentAtCaret()) erase(previousChar(cursor), cursor);
        i++;
        continue;
      }

      // Readline movement: Ctrl+A/E (line start/end), Ctrl+B/F (left/right).
      if ([0x01, 0x05, 0x02, 0x06].includes(code)) {
        mentionCompletion = null;
        if (code === 0x01) cursor = lineStart();
        else if (code === 0x05) cursor = lineEnd();
        else move(code === 0x02 ? -1 : 1);
        i++;
        continue;
      }

      // Ctrl+D deletes forward; Ctrl+K kills from the caret to line end.
      if (code === 0x04 || code === 0x0b) {
        if (code === 0x04 && removeAttachmentAtCaret()) {
          i++;
          continue;
        }
        const end = code === 0x04 ? nextChar(cursor) : lineEnd();
        if (code === 0x0b) removeAttachmentsInRange(cursor, end);
        erase(cursor, end);
        i++;
        continue;
      }

      // Ctrl+U: clear from cursor to start of line (also Cmd+Backspace).
      if (code === 0x15) {
        const start = lineStart();
        removeAttachmentsInRange(start, cursor);
        erase(start, cursor);
        i++;
        continue;
      }

      // Ctrl+W: delete the previous word + any trailing whitespace.
      // macOS Option+Backspace maps to this in many CLIs.
      if (code === 0x17) {
        erase(previousWord(cursor), cursor);
        i++;
        continue;
      }

      // Tab can accept an @ completion too. Remember its query and input
      // row, keeping the raw bytes intact until a later Enter confirms
      // the expanded token in that prompt.
      if (code === 0x09) {
        if (cliStarted && !inResumeDialog && cursor === buf.length) {
          const text = promptText();
          const recovered = recoverMentionCompletion(text, mentionCompletion, promptSnapshot);
          mentionCompletion = beginMentionCompletion(
            recovered || text, promptSnapshot, true,
            { allowLeadingContent: allAttachments().length > 0 },
          );
          if (mentionCompletion) mentionCompletion.typedPrefix = text;
          const token = mentionTokenAt(text);
          if (token) {
            tabbedMentions.push(token);
            typed = typed.slice(0, -token.query.length - 1) + '2'.repeat(token.query.length + 1);
          }
        }
        i++;
        continue;
      }

      // Ctrl+C: closes an open dialog (and clears the line at the input
      // line). Either way the next Enter is at the input line. Before the
      // CLI, the shell drops its line the same way, so a launch line the
      // picker typed and the user cancelled is not read at the next Enter.
      if (code === 0x03) {
        inResumeDialog = false;
        reset();
        i++;
        continue;
      }

      // Other C0 controls: ignore.
      if (code < 32) {
        mentionCompletion = null; // unknown editing/history operations
        i++;
        continue;
      }

      if (isPrintable(code)) {
        insert(ch);
      }
      i++;
    }
  }

  // A comment send from a document, a review or the terminal (main.js,
  // pasteAgentPing). The CLI is sent a pointer in the host's wording; the
  // capture takes the user's own words in its place (sent-words.js), as a
  // paste, so they join whatever is typed in the prompt. A send that submits
  // brings its Enter too; one left in the prompt is the user's to submit. A
  // send before any CLI is no prompt, and is not taken for a shell command.
  // byUser: whether the words are the user's own, as in a comment, or not, as
  // in the passage of an edit sent without any.
  function handleSend(words, { submit = true, byUser = true } = {}) {
    if (locked || !cliStarted) return;
    const text = String(words == null ? '' : words).replace(/\x1b/g, '').trim();
    if (!text) return;
    insert(submit ? text + ' ' : text, byUser); // so that a backslash it ends in is no newline
    hadPaste = true;
    if (submit) handleInput('\r');
  }

  // What was typed before the CLI had a prompt is in none if that is empty: it answered
  // a question, as with the number of a choice. before: what there was by then
  // (typedSoFar); what was typed after it stays.
  function dropTyped(before = buf) {
    if (locked || !buf.startsWith(before)) return;
    const at = cursor;
    erase(0, before.length);
    cursor = Math.max(0, at - before.length);
  }

  // Force the capture into the "locked" state without firing onPrompt.
  function markLocked() {
    locked = true;
    reset();
    pasteBuf = '';
    inPaste = false;
    inResumeDialog = false;
  }

  return {
    handleInput,
    handleSend,
    typedSoFar: () => buf,
    dropTyped,
    notifyCliStarted,
    markLocked,
    isLocked: () => locked,
    _state: () => ({
      cliStarted, locked, buf, inPaste, pasteBuf, hadPaste, inResumeDialog,
      attachments: allAttachments(),
    }),
  };
}

module.exports = { createPromptCapture };
