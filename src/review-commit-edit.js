// Editing on a review page — the md viewer's "edit is a comment" model on
// the review surface (docs/dev/maintainer/md-editing-design.md; marks semantics
// in agent-threads/md/user-intent.md), on the commit message and on the
// blocks of a markdown file's card (review-comments-design.md, "A markdown
// file's card is edited as a document is"). Both are frozen renders
// regenerated from git, so a user edit is a pure suggestion: strike-in-place
// marks over the rendered text, committed as an [Edit] thread in the review
// store with a region anchor. The agent amends the commit message, or changes
// the file; the regen shows the result. Nothing here writes anything — the
// host's io does.
//
// A card shows git's change in place: the words it removed in <del>, the
// words it added in <ins>. An edit is over the file as it now reads, so while
// an edit is open on a block, or rests on it, each removed run becomes an
// empty span that draws its words (inertDeletions): they still show, but no
// caret, strike or word step reaches them, and no offset counts them. Git's
// added words stay where they are; striking one asks to drop it.
//
// Clicks on the commit blocks (.commit-subject and the .commit-body
// paragraphs) follow the md viewer's rules (md-editing-design.md "Click,
// caret and highlight"): a click on a word arms the block for a comment (the
// comment yellow, no caret), and any character typed then opens a comment on
// the whole block (io.openBlockComment). On a card's blocks the page arms a
// word's click itself, as it does all of the prose (web-viewer-preload.js,
// bindArming); the rest below holds for both. A click on the space between two
// words, or after the last one, opens the editor with a block caret there,
// and one on a reopenable edit's own marks reopens it at the click. Over a
// selection inside one commit block, ⌫ strikes the selection and punctuation
// or Space types over it; letters are the page's quote comment. While
// editing the unit is the word (edit-marks.js, word-level editing): ⌫/Delete
// take one, arrows move one, the caret rests after a word. Esc reverts,
// Enter commits + sends, Shift+Enter breaks the line, ⌘Z steps back, ⌘E or
// To comment hands the typed words to a comment, and clicking away commits
// without sending (the review surface's composer rule).
//
// Electron-free: the host supplies IO; esbuild bundles this into the preload.

const { createComposer, normWS, toPromptAction, modKeyLabel, isModKey } = require('./comment-ui');
const { threadHasBeenAnswered } = require('./agent-journal');
const {
  isPlainCommentKey,
  isEditEntryKey,
  markWrapping,
  createMarkEngine,
  gapCharAtPoint,
  blockEndAtPoint,
  blockStartAtPoint,
  blockAtPoint,
  settleGapInsertions,
  markGapCaret,
  unmarkGapCaret,
  serializeMarkedBlock,
  overlayToEnvelope,
  wrapEditEnvelope,
  parseEditEnvelope,
} = require('./edit-marks');
const { snapRangeToWords, startsNewWord, HOLD_WORD_MS } = require('./word-snap');

const COMMIT_BLOCK_SEL = '#commit .commit-subject, #commit .commit-body p';
// A markdown file's card: the blocks of its rendered diff (isEditableBlock
// narrows these to the ones an edit can be over).
const DOC_BLOCK_SEL = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre']
  .map((tag) => `section.file .md-render ${tag}`).join(', ');
const EDIT_BLOCK_SEL = `${COMMIT_BLOCK_SEL}, ${DOC_BLOCK_SEL}`;
// Git's marks on a card, the words its change removed and added; the user's
// own marks carry a class.
const GIT_DEL = 'del:not(.md-pending-del):not(.md-sent-del)';
const GIT_INS = 'ins:not(.md-pending-ins):not(.md-sent-ins)';
const OVERLAY_SEL = '.rv-thread, .rv-quote-thread, .rv-filehdr-thread, .rv-row, '
  + '.rv-compose-row, .rv-quote-compose, .cu-composer, .rv-replybox, .rv-edit-compose';
// Why erasing words git removed strikes nothing.
const REMOVED_REASON = 'These words are gone in this change — comment to keep them';

// A card block, as opposed to the commit message's.
function isDocBlock(block) {
  return !!block && !block.closest('#commit');
}

// A block an edit can be over. A card's block must be its file's own (a
// note beside a :::code slice is the agent's prose, in a section of its
// own), must hold no blocks of its own (a list item with a nested list or
// paragraphs is edited in those), must not be a table's, and must have text
// in the file as it now reads (a block git removed whole has none).
function isEditableBlock(block) {
  if (!block || !block.matches || !block.matches(EDIT_BLOCK_SEL)) return false;
  if (!isDocBlock(block)) return true;
  const section = block.closest('section[data-path]');
  if (!section || !section.classList.contains('file')) return false;
  if (block.closest('table')) return false;
  if (block.tagName !== 'PRE' && block.querySelector('p, ul, ol, pre, blockquote, table, h1, h2, h3, h4, h5, h6')) return false;
  return /\S/.test(newSideText(block));
}

// The editable block a node sits in, or null.
function editableBlockOf(node) {
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  const block = el && el.closest ? el.closest(EDIT_BLOCK_SEL) : null;
  return isEditableBlock(block) ? block : null;
}

// A block's text as the file now reads: without git's removed words. An
// inert deletion draws its words from an attribute, so holds no text.
function newSideText(el) {
  const clone = el.cloneNode(true);
  clone.querySelectorAll(GIT_DEL).forEach((d) => d.remove());
  return clone.textContent;
}

function newSideTextOf(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return newSideText(tmp);
}

// Git's removed words, out of an edit's reach: each run becomes an empty
// span that draws them (the page's CSS, ::before from data-text). They hold
// no text, so the engine's strikes, word steps and offsets pass over them,
// and the line does not reflow under the click that opened the edit.
function inertDeletions(block) {
  for (const del of Array.from(block.querySelectorAll(GIT_DEL))) {
    const span = document.createElement('span');
    span.className = 'rv-git-del';
    span.setAttribute('data-text', del.textContent);
    del.replaceWith(span);
  }
}

// Marked HTML as the envelope reads it: git's additions are the file's text
// like the rest, and its removals are not in it.
function withoutGitMarks(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  tmp.querySelectorAll(`${GIT_DEL}, .rv-git-del`).forEach((d) => d.remove());
  for (const ins of Array.from(tmp.querySelectorAll(GIT_INS))) ins.replaceWith(...Array.from(ins.childNodes));
  return tmp.innerHTML;
}

// Text offset of (node, offset) within root, and back — the minimal caret
// bookkeeping the session needs (undo restore, entry-caret placement). The md
// viewer has a richer shared model. Offsets count the block's text as the
// file now reads, so a spot found before git's removed words went inert
// (a click's) is the same spot after; a spot inside them is where they stand.
function textOffsetIn(root, node, offset) {
  const r = document.createRange();
  try {
    r.setStart(root, 0);
    r.setEnd(node, offset);
  } catch {
    return 0;
  }
  const frag = r.cloneContents();
  frag.querySelectorAll(GIT_DEL).forEach((d) => d.remove());
  return frag.textContent.length;
}

// The text position at `offset`. Where two text nodes meet, a caret goes
// to the start of the later, where the next character is typed beside
// (the engine's caretAtScreenOffset), and a range's end (`end`) to the end
// of the earlier, so it takes in no node it does not reach.
function caretAt(root, offset, end = false) {
  const SHOW_TEXT = (window.NodeFilter && window.NodeFilter.SHOW_TEXT) || 4;
  const walker = document.createTreeWalker(root, SHOW_TEXT, null);
  let remaining = Math.max(0, offset); let n; let lastNode = null;
  while ((n = walker.nextNode())) {
    if (n.parentElement && n.parentElement.closest(GIT_DEL)) continue;
    lastNode = n;
    if (end ? remaining <= n.data.length : remaining < n.data.length) return { node: n, offset: remaining };
    remaining -= n.data.length;
  }
  return lastNode ? { node: lastNode, offset: lastNode.data.length } : null;
}

// The words of a card block's heading: the nearest heading before it in its
// run of the card, as a quote comment names it (comment-ui.js,
// nearestHeading).
function headingBefore(block) {
  const root = block.closest('.md-render');
  if (!root) return '';
  const FOLLOWING = (window.Node && window.Node.DOCUMENT_POSITION_FOLLOWING) || 4;
  let best = '';
  for (const h of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (h === block || !(h.compareDocumentPosition(block) & FOLLOWING)) break;
    best = normWS(h.textContent);
  }
  return best;
}

// Marks an edit's segments onto a card block whose text reads as the edit's
// original (its text and struck runs), keeping the block's inline markup:
// each struck run is wrapped where it stands, one <del> per text node it
// crosses, and each insertion goes in where it was typed. Spaces are
// elastic, as normWS compares them. False, with the block untouched, when
// the text does not line up. (The md viewer's decorateMergedIntoBlock does
// the same for a document, with its rules for headings and table cells.)
function markSegmentsInPlace(block, segments, pending) {
  const SHOW_TEXT = (window.NodeFilter && window.NodeFilter.SHOW_TEXT) || 4;
  const insClass = pending ? 'md-pending-ins' : 'md-sent-ins';
  // The block's text nodes, each with its start: the text it held before
  // any mark went in, so an insertion made here is not counted.
  const walk = () => {
    const nodes = [];
    const walker = document.createTreeWalker(block, SHOW_TEXT, null);
    let n;
    let acc = 0;
    while ((n = walker.nextNode())) {
      if (n.parentElement && n.parentElement.closest(`ins.${insClass}`)) continue;
      nodes.push({ node: n, start: acc });
      acc += n.data.length;
    }
    return nodes;
  };
  const before = walk();
  const text = before.map((t) => t.node.data).join('');
  const original = segments.filter((s) => s.kind !== 'ins').map((s) => s.text).join('');
  const toText = offsetMap(original, text);
  if (!toText) return false;
  // A boundary in the block's text as (node, offset). Between two nodes,
  // the one nearer the block holds it, so an insertion beside a bold word
  // is not made bold; of two as near, the earlier. Never a strike's, or the
  // insertion would read struck.
  const depth = (t) => {
    let d = t.parentElement && t.parentElement.closest('del.md-pending-del, del.md-sent-del') ? 1000 : 0;
    for (let e = t.parentNode; e && e !== block; e = e.parentNode) d += 1;
    return d;
  };
  const pointAt = (nodes, at) => {
    let found = null;
    for (const { node, start } of nodes) {
      if (at < start || at > start + node.data.length) continue;
      if (!found || depth(node) < depth(found.node)) found = { node, offset: at - start };
    }
    return found;
  };
  // What to do, in the text's offsets; done from the end back, so what one
  // does leaves every earlier offset where it was.
  const ops = [];
  let o = 0;
  for (const seg of segments) {
    if (seg.kind === 'ins') {
      if (seg.text) ops.push({ kind: 'ins', at: toText.start(o), text: seg.text, order: ops.length });
      continue;
    }
    const end = o + seg.text.length;
    if (seg.kind === 'del' && seg.text) ops.push({ kind: 'del', from: toText.start(o), to: toText.end(end), order: ops.length });
    o = end;
  }
  const at = (op) => (op.kind === 'ins' ? op.at : op.from);
  ops.sort((a, b) => at(b) - at(a) || b.order - a.order);
  const made = [];
  try {
    for (const op of ops) {
      const nodes = walk();
      if (op.kind === 'ins') {
        const p = pointAt(nodes, op.at);
        if (!p) throw new Error('unplaced');
        const ins = document.createElement('ins');
        ins.className = insClass;
        ins.textContent = op.text;
        const r = document.createRange();
        r.setStart(p.node, p.offset);
        r.collapse(true);
        r.insertNode(ins);
        made.push(ins);
        continue;
      }
      // A strike: within each text node it crosses, from the last back.
      for (let i = nodes.length - 1; i >= 0; i--) {
        const { node, start } = nodes[i];
        const a = Math.max(op.from, start);
        const b = Math.min(op.to, start + node.data.length);
        if (b <= a) continue;
        let mid = node;
        if (b - start < mid.data.length) mid.splitText(b - start);
        if (a > start) mid = mid.splitText(a - start);
        const del = document.createElement('del');
        del.className = pending ? 'md-pending-del' : 'md-sent-del';
        mid.parentNode.insertBefore(del, mid);
        del.appendChild(mid);
        made.push(del);
      }
    }
  } catch {
    for (const el of made.reverse()) {
      if (!el.parentNode) continue;
      if (el.tagName === 'DEL') el.replaceWith(...Array.from(el.childNodes));
      else el.remove();
    }
    block.normalize();
    return false;
  }
  return true;
}

// Offsets in `from` mapped to offsets in `to`, two texts that read the same
// once their runs of white space are one space and their ends are trimmed:
// { start(k), end(k) }, a boundary where a span starts and where one ends.
// Null when they do not read the same.
function offsetMap(from, to) {
  if (from === to) return { start: (k) => k, end: (k) => k };
  const a = collapsed(from);
  const b = collapsed(to);
  if (a.text !== b.text) return null;
  const last = b.text.length;
  const endOf = b.from.length ? b.from[b.from.length - 1] + 1 : 0;
  return {
    // Before the character the boundary's collapsed place stands on.
    start: (k) => { const m = a.at[k]; return m < last ? b.from[m] : endOf; },
    // After the last character before it.
    end: (k) => { const m = a.at[k]; return m > 0 ? b.from[m - 1] + 1 : (b.from.length ? b.from[0] : 0); },
  };
}

// A text with runs of white space made one space and its ends trimmed:
// the text, `at[k]` the collapsed place of the original's boundary k, and
// `from[m]` the original index of collapsed character m.
function collapsed(s) {
  let text = '';
  const at = [];
  const from = [];
  for (let k = 0; k < s.length; k++) {
    at.push(text.length);
    if (/\s/.test(s[k])) {
      if (text && text[text.length - 1] !== ' ') { text += ' '; from.push(k); }
    } else {
      text += s[k];
      from.push(k);
    }
  }
  at.push(text.length);
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    from.pop();
    for (let k = 0; k < at.length; k++) at[k] = Math.min(at[k], text.length);
  }
  return { text, at, from };
}

function setCaret(root, offset) {
  const at = caretAt(root, offset);
  const sel = window.getSelection && window.getSelection();
  if (!at || !sel) return;
  try {
    const range = document.createRange();
    range.setStart(at.node, at.offset);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {}
}

function createCommitEditController(io) {
  // io: {
  //   addEditThread({anchor, body, note, alsoSend, block, startedAt}) -> Promise<{success,...}>,
  //   updateEditThread({threadId, body, note, alsoSend, block, startedAt}) -> Promise<{success,...}>,
  //   discardThread(threadId) -> Promise (or undefined),
  //   sendPending({toPrompt}),   // flush pending threads; no-op when none
  //   openBlockComment(block, seed, quoteRange, seedFrom, startedAt),  // seedFrom 'key': the key that opened it
  //   composerBlocked() -> bool,
  //   sendLabel(revisitThreadId|null) -> string,   // null = this edit is new
  //   threadNeedsSend(thread) -> bool,   // pending (amber) vs sent (slate) marks
  //   threadWhollyUnsent(thread) -> bool, // gate for revisit/dissolve-discard
  //   hostArmedBlock() -> Element|null,  // the card block the page armed (bindArming)
  //   onToast(msg),
  //   platform,
  // }
  let armed = null;   // { block } — clicked commit block, caret span in place
  // The session. baseHtml is what Esc restores (for a revisit: the marked
  // state at open); cleanHtml is the un-marked original the block returns to
  // on commit, when the store becomes the single truth again; origText is the
  // clean text the anchor quotes. `revisit` carries the stored thread being
  // re-entered.
  let session = null;
  let lastUndoAt = 0; // a held ⌘Z steps at the pace a held ⌫ erases
  // Blocks currently decorated from stored edit threads: el -> original innerHTML.
  const decorated = new Map();
  let decoratedState = new Map(); // threadId -> block (this render pass)
  // Pending edits still wholly the user's (open, every message user-authored):
  // clicking back into the block re-enters the edit — an accidental click-away
  // must not cost a discard-and-retype. block -> { threadId, cleanHtml, note }.
  const revisitInfo = new Map();

  const engine = createMarkEngine({ beforeMutate: () => pushUndo() });

  // The blocks an edit anchored to `path` can be on: the commit message's,
  // or the editable blocks of that file's cards.
  function blocksFor(path) {
    if (!path || path === '(commit message)') return Array.from(document.querySelectorAll(COMMIT_BLOCK_SEL));
    return Array.from(document.querySelectorAll(DOC_BLOCK_SEL)).filter((b) => {
      const section = b.closest('section[data-path]');
      return section && section.getAttribute('data-path') === path && isEditableBlock(b);
    });
  }

  function disarm() {
    if (armed && armed.block) armed.block.classList.remove('rv-edit-armed');
    armed = null;
  }

  // A key typed on an armed block opens a comment on the whole block; noted
  // so that comment offers no To edit (a whole block has no spot to edit at).
  // Any click forgets it.
  let blockComment = null;

  // The gap under (x, y) as a text offset: just before the space between two
  // words, before the block's first word or after its last. Null elsewhere,
  // and by words git removed: the file has no such spot.
  function gapOffsetIn(block, x, y) {
    const removed = (node) => !!(node.parentElement && node.parentElement.closest(GIT_DEL));
    const gap = gapCharAtPoint(block, x, y);
    if (gap) return removed(gap.node) ? null : textOffsetIn(block, gap.node, gap.index);
    const start = blockStartAtPoint(block, x, y);
    if (start) return removed(start.node) ? null : textOffsetIn(block, start.node, start.offset);
    const end = blockEndAtPoint(block, x, y);
    return end ? textOffsetIn(block, end.node, end.offset) : null;
  }

  // ——— arming: a click on a commit block's words arms it for a comment ———
  // On a card's block a word's click is the page's: it arms the block as it
  // does the rest of the prose. Here only a gap or a mark of the user's own,
  // which open the editor.
  function onDocClick(event) {
    if (session) return; // session has its own click-away handling
    const t = event.target;
    if (!t || !t.closest) { disarm(); return; }
    if (t.closest(OVERLAY_SEL)) return; // clicks in overlay UI never disarm-toggle
    blockComment = null;
    // A double click in the margin asks for the three columns, so only a
    // single one is at a block's start.
    const block = event.detail <= 1 ? blockAtPoint(t, event.clientX, event.clientY, editableBlockOf) : editableBlockOf(t);
    if (!block) { disarm(); return; }
    const doc = isDocBlock(block);
    const sel = window.getSelection && window.getSelection();
    if (sel && !sel.isCollapsed && String(sel)) { disarm(); if (!doc) armed = { block }; return; } // the selection is the target
    // A block whose sent edit awaits the agent takes comments only: a click
    // anywhere on it, a gap or a mark included, arms it for one.
    if (sealedReason(block)) {
      disarm();
      if (doc) return;
      armed = { block };
      block.classList.add('rv-edit-armed');
      return;
    }
    // What's under the pointer picks the state: the user's own mark reopens
    // the edit at the click; a gap between two words, or the block's start or
    // end, opens the editor there; a word arms the block for a comment.
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(event.clientX, event.clientY);
    const at = range && block.contains(range.startContainer) ? textOffsetIn(block, range.startContainer, range.startOffset) : null;
    const onMark = !!t.closest('del.md-pending-del, ins.md-pending-ins');
    const gapAt = !onMark && event.detail <= 1 ? gapOffsetIn(block, event.clientX, event.clientY) : null;
    disarm();
    if (onMark || gapAt != null) {
      openSession(block, null, gapAt != null ? gapAt : at, null);
      if (session) {
        // A link beside the gap is text here, as everywhere in the prose.
        if (t.closest('a[href]')) event.preventDefault();
        if (gapAt != null) {
          session.gapOpened = true;
          showGapCaret(gapAt);
        } else {
          restBetweenWords(engine.settleCaretAfterWord(session.block)); // your own word
        }
        return;
      }
    }
    if (doc) return;
    armed = { block };
    block.classList.add('rv-edit-armed');
  }

  // ——— dispatch + session keys ———
  function onKeydownCapture(event) {
    if (session) { onSessionKey(event); return; }
    if (io.composerBlocked && io.composerBlocked()) return;
    const t = event.target;
    const tag = t && t.tagName ? t.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'INPUT' || (t && t.isContentEditable)) return;

    // Esc lets go of an armed block before it is anything else's, as on a
    // document, where it clears the armed passage first. A selection in it
    // goes too: the page lets go of that (web-viewer-preload.js,
    // bindEscape), so the key goes on there.
    if (event.key === 'Escape' && armed) {
      disarm();
      const live = window.getSelection && window.getSelection();
      if (live && !live.isCollapsed && String(live)) return;
      event.preventDefault();
      return;
    }

    // Selection inside ONE editable block: ⌫ strikes it as an edit;
    // punctuation or Space types over it. Letters and digits are the page's:
    // its quote comment takes the selection.
    const sel = window.getSelection && window.getSelection();
    if (sel && !sel.isCollapsed && String(sel)) {
      const k = event.key;
      if (isEditEntryKey(event) && (k === 'Backspace' || k === 'Delete' || (typeof k === 'string' && [...k].length === 1))) {
        const range = sel.rangeCount ? sel.getRangeAt(0) : null;
        const block = range && editableBlockOf(range.commonAncestorContainer);
        if (block && block.contains(range.startContainer) && block.contains(range.endContainer)) {
          // On a sealed block every character is the quote comment's, and
          // erasing says why it strikes nothing. So it is on words git
          // removed, which the file no longer has.
          const sealed = sealedReason(block) || (onlyRemoved(range) ? REMOVED_REASON : '');
          if (sealed && k !== 'Backspace' && k !== 'Delete') return;
          event.preventDefault();
          event.stopPropagation();
          if (sealed) { if (io.onToast) io.onToast(sealed); return; }
          openSession(block, event, null, range);
          return;
        }
      }
      return;
    }

    // An armed block holds no caret: every typed character opens a comment on
    // the whole block. Erasing on a sealed one says why it strikes nothing;
    // a card's block is armed by the page, and only that is said here.
    const hostArmed = !armed && io.hostArmedBlock ? editableBlockOf(io.hostArmedBlock()) : null;
    if (hostArmed && (event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const sealed = sealedReason(hostArmed);
      if (sealed && io.onToast) {
        event.preventDefault();
        io.onToast(sealed);
      }
      return;
    }
    if (!armed || !armed.block || !document.body.contains(armed.block)) return;
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const sealed = sealedReason(armed.block);
      if (sealed && io.onToast) {
        event.preventDefault();
        io.onToast(sealed);
      }
      return;
    }
    if (isPlainCommentKey(event) && event.key !== ' ') {
      event.preventDefault();
      event.stopPropagation();
      const block = armed.block;
      disarm();
      blockComment = block;
      if (io.openBlockComment) io.openBlockComment(block, event.key, null, 'key');
    }
  }

  // Whether a range holds only words git removed: none of the file's text.
  function onlyRemoved(range) {
    const anc = range.commonAncestorContainer;
    const el = anc && (anc.nodeType === 1 ? anc : anc.parentElement);
    if (el && el.closest && el.closest(GIT_DEL)) return true;
    const frag = range.cloneContents();
    if (!frag.querySelector(GIT_DEL)) return false;
    frag.querySelectorAll(GIT_DEL).forEach((d) => d.remove());
    return !/\S/.test(frag.textContent);
  }

  // ——— the edit session ———
  // The next mutation joins the current step instead of starting one.
  function joinUndoStep() {
    const sess = session;
    if (!sess || sess.undoLatch) return;
    sess.undoLatch = true;
    queueMicrotask(() => { sess.undoLatch = false; syncToComment(); });
  }

  function pushUndo() {
    if (!session || session.undoLatch) return;
    session.undoLatch = true;
    queueMicrotask(() => { if (session) { session.undoLatch = false; syncToComment(); } });
    const sel = window.getSelection && window.getSelection();
    let caret = 0;
    if (sel && sel.rangeCount && session.block.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0);
      caret = textOffsetIn(session.block, r.startContainer, r.startOffset);
    }
    session.undoStack.push({ html: session.block.innerHTML, caret });
    session.redoStack = [];
  }

  function undoStep(redo) {
    if (!session) return;
    const from = redo ? session.redoStack : session.undoStack;
    if (!from.length) return;
    const to = redo ? session.undoStack : session.redoStack;
    const sel = window.getSelection && window.getSelection();
    let caret = 0;
    if (sel && sel.rangeCount && session.block.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0);
      caret = textOffsetIn(session.block, r.startContainer, r.startOffset);
    }
    to.push({ html: session.block.innerHTML, caret });
    const snap = from.pop();
    clearGapCaret();
    session.typedTo = null;
    session.erasedTo = null;
    session.block.innerHTML = snap.html;
    try { session.block.focus({ preventScroll: true }); } catch {}
    setCaret(session.block, snap.caret);
    restBetweenWords(caretOffsetIn(session.block));
    syncToComment();
  }

  // entryText: a comment's words moving in by To edit; they enter as those
  // keystrokes would have (over the selection, or at the caret).
  // A block whose edit is sent takes comments only until the agent answers
  // it: why it takes no edit, as its toast line, or ''. Only an edit no
  // reply has touched is drawn (decorateEditThreads), so a drawn one that is
  // not revisitable (wholly unsent) was sent, in this session or an earlier.
  function sealedReason(block) {
    if (!block || !block.classList.contains('rv-edit-decorated') || revisitInfo.has(block)) return '';
    return 'This edit is sent — awaiting the agent';
  }

  // startedAt: when the words were begun, if before this session (a comment
  // turned into the edit); a message names what it was begun before.
  function openSession(block, entryEvent, caretOffset, entrySelection, entryText = null, startedAt = null) {
    if (session) return;
    const revisit = revisitInfo.get(block) || null;
    const sealed = sealedReason(block);
    if (sealed) {
      disarm();
      if (io.onToast) io.onToast(sealed);
      return;
    }
    disarm();
    if (io.onEditStart) io.onEditStart(); // host disarms its quote and highlight
    block.normalize();
    // The selection's ends survive git's removed words going inert, carried
    // across as offsets in the file's text (an end inside them lands where
    // they stand); a block with none keeps its range as it is.
    const carried = entrySelection && block.querySelector(GIT_DEL) ? {
      start: textOffsetIn(block, entrySelection.startContainer, entrySelection.startOffset),
      end: textOffsetIn(block, entrySelection.endContainer, entrySelection.endOffset),
    } : null;
    let entryRange = entrySelection && !carried ? entrySelection.cloneRange() : null;
    session = {
      block,
      revisit,
      baseHtml: block.innerHTML, // Esc target: for a revisit, the marked state
      cleanHtml: revisit ? revisit.cleanHtml : block.innerHTML,
      origText: revisit ? newSideTextOf(revisit.cleanHtml) : newSideText(block),
      note: revisit ? (revisit.note || '') : '',
      undoStack: [],
      redoStack: [],
      undoLatch: false,
      // What To comment needs: the selection the editor opened on (its text
      // and offsets).
      entrySelection: null,
      gapCaret: null,
      startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
    };
    if (revisit) {
      // The session owns the block now; the decoration pass must not restore
      // over live typing, and the block sheds its sealed look while editable.
      decorated.delete(block);
      revisitInfo.delete(block);
      block.classList.remove('rv-edit-decorated', 'rv-edit-pending', 'rv-edit-revisitable');
    }
    inertDeletions(block);
    if (carried) {
      const a = caretAt(block, carried.start);
      const b = caretAt(block, carried.end, true);
      if (a && b) {
        entryRange = document.createRange();
        entryRange.setStart(a.node, a.offset);
        entryRange.setEnd(b.node, b.offset);
      }
    }
    session.unwire = wireSurface(block);
    refreshGapHover(); // the pointer turns amber over all of the block
    attachStrip(session, block);
    try { block.focus({ preventScroll: true }); } catch {}
    enterSession(session, block, entryEvent, caretOffset, entryRange, entryText);
    syncToComment();
  }

  function enterSession(sess, block, entryEvent, caretOffset, entrySelection, entryText) {
    const k = entryEvent ? entryEvent.key : '';
    const typed = typeof entryText === 'string';
    if (entrySelection) {
      sess.entrySelection = {
        text: entrySelection.toString(),
        start: textOffsetIn(block, entrySelection.startContainer, entrySelection.startOffset),
        end: textOffsetIn(block, entrySelection.endContainer, entrySelection.endOffset),
      };
      if (typed) {
        if (entryText) {
          engine.strikeInBlock(block, entrySelection, 'after');
          engine.insertAtGap(entryText, block);
          sess.typedTo = caretOffsetIn(block);
          sess.typedWord = entryText;
        } else {
          // The bare switch: the selection comes back live, ready to type over.
          const s = window.getSelection && window.getSelection();
          if (s) { s.removeAllRanges(); s.addRange(entrySelection); }
        }
        return;
      }
      if (k === 'Backspace' || k === 'Delete') {
        engine.eraseInBlock(block, entrySelection, { backward: k === 'Backspace', selection: true, repeat: !!entryEvent.repeat });
        restBetweenWords(caretOffsetIn(block));
        return;
      }
      // Typed over, the selection strikes and your words come in as their
      // own word after it.
      engine.strikeInBlock(block, entrySelection, 'after');
      engine.insertAtGap(k, block);
      sess.typedTo = caretOffsetIn(block); // the keys after it join its step, to the end of its word
      sess.typedWord = k;
      return;
    }
    const max = block.textContent.length; // current content: marks included on a revisit
    const caret = Math.max(0, Math.min(caretOffset != null ? caretOffset : max, max));
    if (typed) {
      setCaret(block, caret);
      engine.insertAtGap(entryText, block);
      return;
    }
    if (!entryEvent || k.startsWith('Arrow')) { setCaret(block, caret); return; }
    if (k === 'Backspace' || k === 'Delete') {
      setCaret(block, caret);
      engine.eraseAtCaret(block, { backward: k === 'Backspace', repeat: !!entryEvent.repeat });
      restBetweenWords(caretOffsetIn(block));
    } else if (k === 'Enter') {
      setCaret(block, caret);
      engine.insertLineBreakInBlock();
    } else {
      setCaret(block, caret);
      engine.insertAtGap(k, block);
    }
  }

  // The editing surface: typing intercepted wholesale — deletes strike,
  // printables insert marked, structure never changes (edit-marks engine).
  function wireSurface(el) {
    const onPaste = (event) => {
      event.preventDefault();
      if (session) { session.typedTo = null; session.erasedTo = null; }
      onSelectionChange(); // the block caret holds only where it was put
      const atGap = clearGapCaret();
      const text = event.clipboardData ? String(event.clipboardData.getData('text/plain') || '') : '';
      const s = window.getSelection && window.getSelection();
      const over = !!(s && s.rangeCount && !s.getRangeAt(0).collapsed);
      if (over) engine.strikeInBlock(el, s.getRangeAt(0), 'after');
      const flat = text.replace(/\s+/g, ' ');
      if (atGap || over) engine.insertAtGap(flat.trim(), el); else engine.insertMarkedInBlock(flat);
    };
    const onBeforeInput = (event) => {
      const t = event.inputType || '';
      const typing = t === 'insertText' || t === 'insertReplacementText' || t === 'insertFromComposition';
      // Any other input ends the typed (or erased) word's step.
      if (!typing && session) session.typedTo = null;
      if (!/^delete(Content|Word)(Backward|Forward)$/.test(t) && session) session.erasedTo = null;
      // Any input ends the gap caret; text typed there makes its own word.
      onSelectionChange(); // the block caret holds only where it was put
      const atGap = clearGapCaret();
      if (t.indexOf('delete') === 0) {
        event.preventDefault();
        const s = window.getSelection();
        const wasSelection = !!(s && s.rangeCount && !s.getRangeAt(0).collapsed);
        const ranges = event.getTargetRanges ? event.getTargetRanges() : [];
        const sr = ranges && ranges[0];
        // ⌫/Delete (Option/Ctrl+⌫ too) strike or restore a page word whole,
        // and take your own text as the browser would; a selection, and the
        // line deletes, keep the browser's span.
        if (!wasSelection && /^delete(Content|Word)(Backward|Forward)$/.test(t)) {
          const backward = t.endsWith('Backward');
          // Erasing your own text is a step a word at a time, as typing it
          // is: a press that goes on from where the last left the caret
          // joins its step unless it reaches another word (startsNewWord).
          const target = engine.eraseTarget(el, { backward, range: sr || null });
          const erasing = target && target.yours ? target.text : null;
          const joins = !!session && erasing != null && session.erasedTo != null && session.erasedBack === backward
            && session.erasedTo === caretOffsetIn(el) && !startsNewWord(session.erased, erasing, backward);
          if (joins) joinUndoStep();
          if (engine.eraseAtCaret(el, { backward, range: sr || null })) restBetweenWords(caretOffsetIn(el));
          if (session) {
            session.erasedTo = erasing != null ? caretOffsetIn(el) : null;
            session.erasedBack = backward;
            session.erased = !joins ? erasing : backward ? erasing + session.erased : session.erased + erasing;
          }
          return;
        }
        if (sr) {
          const r = document.createRange();
          r.setStart(sr.startContainer, sr.startOffset);
          r.setEnd(sr.endContainer, sr.endOffset);
          engine.eraseInBlock(el, r, { backward: t.indexOf('Forward') === -1, selection: wasSelection });
          restBetweenWords(caretOffsetIn(el));
        }
        return;
      }
      if (t === 'insertText' || t === 'insertReplacementText' || t === 'insertFromComposition') {
        event.preventDefault();
        // At the block caret, or over a selection, the text is a new word;
        // at the bar (you are typing) it extends your word.
        const s = window.getSelection();
        const over = !!(s && s.rangeCount && !s.getRangeAt(0).collapsed);
        // A typed word is one undo step: a key typed where the last one left
        // the caret joins that step unless it starts the next word
        // (startsNewWord). A composition is a step of its own.
        const data = event.data || '';
        const joins = !!session && !atGap && !over && t !== 'insertFromComposition' && session.typedTo != null
          && session.typedTo === caretOffsetIn(el) && !startsNewWord(session.typedWord, data);
        if (joins) joinUndoStep();
        if (over) engine.strikeInBlock(el, s.getRangeAt(0), 'after');
        if (atGap || over) engine.insertAtGap(data, el); else engine.insertMarkedInBlock(data);
        if (session) { session.typedTo = caretOffsetIn(el); session.typedWord = joins ? session.typedWord + data : data; }
        return;
      }
      // no new blocks, no formatting, no native undo (it can't see our marks)
      if (t.startsWith('format') || t === 'insertParagraph' || t === 'insertLineBreak'
        || t === 'insertFromDrop' || t === 'insertHorizontalRule'
        || t === 'insertOrderedList' || t === 'insertUnorderedList'
        || t === 'historyUndo' || t === 'historyRedo') {
        event.preventDefault();
      }
    };
    // Inside the live block too, a single click on a gap puts the gap caret
    // there; a click on a word rests the caret after it.
    const onClick = (event) => {
      if (event.detail > 1 || !session || session.block !== el) return;
      const s = window.getSelection && window.getSelection();
      if (s && s.rangeCount && !s.getRangeAt(0).collapsed) return;
      const gap = gapCharAtPoint(el, event.clientX, event.clientY);
      if (gap) { showGapCaret(textOffsetIn(el, gap.node, gap.index)); return; }
      clearGapCaret();
      restBetweenWords(engine.settleCaretAfterWord(el));
    };
    // A selection made inside the open edit covers the page's words whole;
    // an end in your own text stays where it is.
    const onMouseup = () => setTimeout(() => {
      const s = window.getSelection && window.getSelection();
      if (!s || !s.rangeCount || s.isCollapsed) return;
      const range = s.getRangeAt(0);
      if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return;
      const snapped = snapRangeToWords(range, () => el, { exact: (n) => !!markWrapping(n, 'ins.md-pending-ins') });
      if (!snapped) return;
      s.removeAllRanges();
      s.addRange(snapped);
    }, 0);
    // The gap caret lives exactly as long as the caret stays at its gap.
    const onSelectionChange = () => {
      if (!session || !session.gapCaret) return;
      const s = window.getSelection && window.getSelection();
      const r = s && s.rangeCount ? s.getRangeAt(0) : null;
      const here = r && r.collapsed && el.contains(r.startContainer) ? textOffsetIn(el, r.startContainer, r.startOffset) : null;
      if (here !== session.gapCaret.offset) clearGapCaret();
    };
    el.addEventListener('paste', onPaste);
    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('click', onClick);
    el.addEventListener('mouseup', onMouseup);
    document.addEventListener('selectionchange', onSelectionChange);
    el.setAttribute('contenteditable', 'true');
    el.spellcheck = true;
    el.classList.add('md-rendered-editing');
    return () => {
      el.removeEventListener('paste', onPaste);
      el.removeEventListener('beforeinput', onBeforeInput);
      el.removeEventListener('click', onClick);
      el.removeEventListener('mouseup', onMouseup);
      document.removeEventListener('selectionchange', onSelectionChange);
      el.removeAttribute('contenteditable');
      el.classList.remove('md-rendered-editing');
    };
  }

  // The edit's one control (md's grammar): note textarea + Revert + Send under
  // the block. column-span:all in CSS so it escapes the commit body's columns.
  function attachStrip(sess, block) {
    const wrap = document.createElement('div');
    wrap.className = 'rv-edit-compose';
    const composer = createComposer({
      placeholder: 'Note for the agent about this edit...',
      seed: sess.note || '',
      rows: 2,
      onCancel: () => revert(),
      onInput: (ctx) => { sess.note = ctx.textarea.value; syncToComment(); },
      actions: [
        // Revert drops the whole edit, a reopened one included (its thread is
        // discarded); Esc backs out of this session only.
        { label: 'Revert', onClick: () => revertWhole() },
        {
          // A revisit updates a thread that is already in the send tally; a
          // fresh edit adds one. The host resolves which from the id.
          label: (io.sendLabel && io.sendLabel(sess.revisit ? sess.revisit.threadId : null)) || 'Send',
          title: 'Enter',
          primary: true,
          onClick: () => commit(true),
        },
        toPromptAction(() => commit(true, { toPrompt: true })),
        // The mirror of the comment's To edit, present only while the edit is
        // one a comment could have made (syncToComment).
        {
          label: 'To comment',
          key: 'e',
          shortcut: modKeyLabel('e'),
          title: 'Take what you typed out of the message into a comment',
          onClick: () => toComment(),
        },
      ],
    });
    sess.toCommentButton = Array.from(composer.root.querySelectorAll('.cu-btn'))
      .find((b) => b.textContent.startsWith('To comment')) || null;
    wrap.appendChild(composer.root);
    block.parentNode.insertBefore(wrap, block.nextSibling);
    sess.composerWrap = wrap;
    sess.composer = composer;
  }

  function onSessionKey(event) {
    if (!session) return;
    const inStrip = session.composerWrap && session.composerWrap.contains(event.target);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      revert();
      return;
    }
    if (inStrip) return; // the composer's own keydown handles Enter/Esc there
    const inBlock = session.block === event.target || session.block.contains(event.target);
    if (!inBlock) return;
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      // At a fresh gap caret Enter breaks the line there, as a first key on
      // an armed block does; once anything is done it sends.
      const fresh = !(session.undoStack && session.undoStack.length);
      const atGap = clearGapCaret() && fresh;
      if (event.shiftKey || atGap) engine.insertLineBreakInBlock();
      else commit(true);
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.metaKey && !event.ctrlKey
      && !engine.yoursBeside(session.block, event.key === 'ArrowLeft')) {
      // Across the page's text the caret moves a word at a time (Shift: the
      // selection grows by words); through your own text the browser moves
      // it a letter.
      event.preventDefault();
      event.stopPropagation();
      const backward = event.key === 'ArrowLeft';
      if (event.shiftKey) engine.extendByWord(session.block, backward);
      else {
        clearGapCaret();
        restBetweenWords(engine.moveByWord(session.block, backward));
      }
      return;
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown')
      && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      // The line move is the browser's; a caret that lands inside a page
      // word then rests after it.
      const sess = session;
      setTimeout(() => {
        if (session !== sess) return;
        clearGapCaret();
        restBetweenWords(engine.settleCaretAfterWord(sess.block));
      }, 0);
      return;
    }
    if (isModKey(event, 'e')) {
      event.preventDefault();
      event.stopPropagation();
      toComment();
      return;
    }
    // ⌘Z / ⇧⌘Z; elsewhere Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y.
    const mac = io.platform === 'darwin';
    const mod = mac ? event.metaKey : event.ctrlKey;
    const k = String(event.key).toLowerCase();
    if (mod && !event.altKey && (k === 'z' || (!mac && k === 'y'))) {
      event.preventDefault();
      event.stopPropagation();
      // Held, a step every HOLD_WORD_MS.
      if (event.repeat && Date.now() - lastUndoAt < HOLD_WORD_MS) return;
      lastUndoAt = Date.now();
      undoStep(event.shiftKey || k === 'y');
    }
  }

  // Click-away commits the edit as a thread without sending — the review
  // composer rule ("moving away IS the no-send commit"). Capture phase so it
  // beats other handlers; clicks inside the block or its strip stay live.
  function onDocMousedownCapture(event) {
    if (!session) return;
    const t = event.target;
    // A double-click on a commit block selects the word, as on a document.
    // Its first click, at a word's edge, may have opened this editor at the
    // gap; while nothing has been typed, the second press ends the edit and
    // selects the word there, which the edit's re-render took from under
    // the browser's own.
    if (event.detail >= 2 && session.gapOpened && session.block.contains(t)
      && !session.undoStack.length && !(session.note || '').trim()) {
      revert();
      if (selectWordAt(event.clientX, event.clientY)) event.preventDefault();
      return;
    }
    if (session.block.contains(t)) return;
    if (session.composerWrap && session.composerWrap.contains(t)) return;
    // In the margin just before the block's first letter: the edit goes on,
    // at the block's start.
    if (event.button === 0 && event.detail <= 1 && t.closest && !t.closest(OVERLAY_SEL)
      && blockAtPoint(t, event.clientX, event.clientY, editableBlockOf, session.block) === session.block) {
      event.preventDefault();
      session.block.focus({ preventScroll: true });
      showGapCaret(gapOffsetIn(session.block, event.clientX, event.clientY));
      return;
    }
    commit(false);
  }

  // The word under (x, y), selected as a double-click's: the letter there,
  // grown to its word's edges (word-snap.js). False on a space or off the
  // text.
  function selectWordAt(x, y) {
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    const node = range && range.startContainer;
    if (!node || node.nodeType !== 3) return false;
    for (const at of [range.startOffset, range.startOffset - 1]) {
      if (at < 0 || at >= node.length || /\s/.test(node.data[at])) continue;
      const letter = document.createRange();
      letter.setStart(node, at);
      letter.setEnd(node, at + 1);
      const box = letter.getBoundingClientRect();
      if (x < box.left - 1 || x > box.right + 1) continue;
      const word = snapRangeToWords(letter, editableBlockOf);
      if (!word) return false;
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(word);
      return true;
    }
    return false;
  }

  function teardown(restoreHtml) {
    if (!session) return;
    clearGapCaret();
    const sess = session;
    session = null;
    refreshGapHover();
    if (sess.unwire) sess.unwire();
    if (sess.composerWrap) sess.composerWrap.remove();
    if (restoreHtml != null) sess.block.innerHTML = restoreHtml;
  }

  function revert() {
    if (!session) return;
    const sess = session;
    teardown(sess.baseHtml);
    if (sess.revisit) {
      // Back to the resting decorated state: the thread is untouched, so the
      // block is still its pending, revisitable decoration.
      decorated.set(sess.block, sess.cleanHtml);
      revisitInfo.set(sess.block, sess.revisit);
      sess.block.classList.add('rv-edit-decorated', 'rv-edit-pending', 'rv-edit-revisitable');
    }
  }

  // Revert on the strip: the whole edit goes. A reopened edit's thread is
  // discarded, as Revert drops a reopened edit in the md viewer.
  function revertWhole() {
    if (!session) return;
    const sess = session;
    if (!sess.revisit) { revert(); return; }
    teardown(sess.cleanHtml);
    if (io.discardThread) io.discardThread(sess.revisit.threadId);
  }

  // An open edit goes with everything else that is discarded: a reopened
  // one's thread is the caller's to drop.
  function drop() {
    if (!session) return;
    if (session.revisit) teardown(session.cleanHtml); else revert();
  }

  // ——— the gap caret: the native caret just before the space, drawn as a
  // block (caret-shape) over exactly the space it will type into (md viewer's
  // showGapCaret) ———
  function showGapCaret(offset) {
    clearGapCaret();
    if (!session) return;
    const block = session.block;
    if (!engine.isBetweenWords(block, offset)) return;
    setCaret(block, offset);
    markGapCaret(block, !/\S/.test(block.textContent.slice(offset)));
    session.gapCaret = { offset };
  }

  // A caret at rest between the page's words is the block caret: typing
  // there makes a new word with its own spaces. Touching your own text it is
  // the bar, and typing goes on with your text.
  function restBetweenWords(offset) {
    if (!session || offset == null) return;
    showGapCaret(engine.restingOffset(session.block, offset)); // on the space before a word
  }

  function caretOffsetIn(el) {
    const s = window.getSelection && window.getSelection();
    if (!s || !s.rangeCount || !el.contains(s.focusNode)) return null;
    return textOffsetIn(el, s.focusNode, s.focusOffset);
  }

  // Ends the gap caret; true when there was one (the key that ended it acts
  // at the gap).
  function clearGapCaret() {
    const open = !!(session && session.gapCaret);
    if (session) session.gapCaret = null;
    for (const el of document.querySelectorAll('.md-gap-caret')) unmarkGapCaret(el);
    return open;
  }

  // ——— To comment / To edit: words move between an edit and a comment ———
  function outerInsertions(block) {
    return Array.from(block.querySelectorAll('ins.md-pending-ins'))
      .filter((ins) => !(ins.parentElement && ins.parentElement.closest('ins.md-pending-ins')));
  }

  // An edit converts while it is one a comment could have made: text typed at
  // one spot or over the selection it opened on, as a new edit, with no note.
  // So To edit and To comment undo each other; anything more would be dropped.
  function convertsToComment(sess) {
    if (!sess || sess.revisit || (sess.note && sess.note.trim())) return false;
    const inss = outerInsertions(sess.block);
    if (inss.length > 1) return false;
    const dels = Array.from(sess.block.querySelectorAll('del.md-pending-del'));
    if (!dels.length) return true;
    if (!sess.entrySelection) return false;
    try {
      const span = document.createRange();
      span.setStartBefore(dels[0]);
      span.setEndAfter(dels[dels.length - 1]);
      if (span.toString() !== sess.entrySelection.text) return false;
      if (!inss.length) return true;
      const FOLLOWING = (window.Node && window.Node.DOCUMENT_POSITION_FOLLOWING) || 4;
      if (!(dels[dels.length - 1].compareDocumentPosition(inss[0]) & FOLLOWING)) return false;
      const between = document.createRange();
      between.setStartAfter(dels[dels.length - 1]);
      between.setEndBefore(inss[0]);
      return between.toString() === '';
    } catch {
      return false;
    }
  }

  function syncToComment() {
    if (session && session.toCommentButton) session.toCommentButton.hidden = !convertsToComment(session);
  }

  // To comment: the typed words leave the message and open as a comment, on
  // the selection the editor struck or else on the whole block.
  function toComment() {
    const sess = session;
    if (!convertsToComment(sess)) return;
    const inss = outerInsertions(sess.block);
    const text = inss.length ? inss[0].textContent.trim() : '';
    const struck = !!sess.block.querySelector('del.md-pending-del');
    const { block, entrySelection, startedAt } = sess;
    revert();
    let range = null;
    if (struck && entrySelection) {
      const a = caretAt(block, entrySelection.start);
      const b = caretAt(block, entrySelection.end, true);
      if (a && b) {
        range = document.createRange();
        range.setStart(a.node, a.offset);
        range.setEnd(b.node, b.offset);
      }
    } else {
      blockComment = block;
    }
    if (io.openBlockComment) io.openBlockComment(block, text, range, undefined, startedAt);
  }

  // The block a quote can become an edit in: a selection inside one block.
  // A comment on a whole armed block has nowhere to edit at.
  // The block a range lies in, when an edit can take it: not one being
  // commented on, not a sealed one (it takes comments only), and not where
  // the range holds only words git removed.
  function blockForRange(range) {
    if (!range) return null;
    const a = editableBlockOf(range.startContainer);
    if (!a || a !== editableBlockOf(range.endContainer) || a === blockComment || sealedReason(a)) return null;
    if (onlyRemoved(range)) return null;
    return a;
  }

  // To edit from the quote composer: the words type over the quoted text.
  function editFromComment(range, text, startedAt = null) {
    const block = blockForRange(range);
    if (!block || session) return false;
    disarm();
    const r = range.cloneRange();
    if (!block.contains(r.startContainer)) r.setStart(block, 0);
    if (!block.contains(r.endContainer)) r.setEnd(block, block.childNodes.length);
    openSession(block, null, null, r, text, startedAt);
    return !!session;
  }

  // The pointer is amber where a click edits and plain where it comments, so
  // a click's meaning shows before it: amber over a gap, and while an edit is
  // open over all of its block, where a click on a word moves the caret after
  // it (elsewhere that click ends the edit and arms its block).
  let gapHoverRaf = 0;
  let gapHoverAt = null;
  function onGapHover(event) {
    gapHoverAt = { x: event.clientX, y: event.clientY, el: event.target };
    refreshGapHover();
  }

  // Read again when an edit opens or ends under a pointer that stays put.
  function refreshGapHover() {
    if (gapHoverRaf || !gapHoverAt) return;
    gapHoverRaf = requestAnimationFrame(() => {
      gapHoverRaf = 0;
      const p = gapHoverAt;
      // What is under the pointer now: an edit's end can redraw its block.
      let el = null;
      if (typeof document.elementFromPoint === 'function') {
        try { el = document.elementFromPoint(p.x, p.y); } catch {}
      }
      el = el || p.el;
      const block = el.closest(OVERLAY_SEL) ? null : blockAtPoint(el, p.x, p.y, editableBlockOf, session && session.block);
      const editable = block && (!block.classList.contains('rv-edit-decorated') || revisitInfo.has(block));
      const editsOn = !!session && block === session.block;
      document.body.classList.toggle('rv-gap-hover', !!(editsOn || (editable && gapOffsetIn(block, p.x, p.y) != null)));
    });
  }

  function commit(alsoSend, { toPrompt = false } = {}) {
    if (!session) return;
    const sess = session;
    clearGapCaret();
    settleGapInsertions(sess.block);
    const hasMarks = !!sess.block.querySelector('del.md-pending-del, ins.md-pending-ins');
    const serialized = hasMarks ? withoutGitMarks(serializeMarkedBlock(sess.block)) : '';
    const inner = hasMarks ? overlayToEnvelope(serialized) : '';
    const marked = /<del>|<ins>/.test(inner);
    if (!marked) {
      // A revisit whose marks all dissolved IS the discard; a fresh session
      // with no marks was never an edit. Send still keeps its "Send all (n)"
      // promise: once the discard settles, the host flushes any threads
      // still pending (a no-op when nothing is).
      let done = null;
      if (sess.revisit) {
        teardown(sess.cleanHtml);
        if (io.discardThread) done = io.discardThread(sess.revisit.threadId);
      } else revert();
      if (alsoSend && io.sendPending) Promise.resolve(done).then(() => io.sendPending({ toPrompt }));
      return done;
    }
    const body = wrapEditEnvelope(inner);
    const note = (sess.note || '').trim();
    // Restore the block first: the stored thread is the single truth, and the
    // decoration pass re-marks it from the store on the next render.
    teardown(sess.cleanHtml);
    const begun = { block: sess.block, startedAt: sess.startedAt };
    const write = sess.revisit
      ? io.updateEditThread({ threadId: sess.revisit.threadId, body, note, alsoSend: !!alsoSend, toPrompt, ...begun })
      : io.addEditThread({
          anchor: anchorFor(sess.block, sess.origText),
          body, note, alsoSend: !!alsoSend, toPrompt, ...begun,
        });
    return Promise.resolve(write).then((res) => {
      if (!res || !res.success) {
        if (io.onToast) io.onToast((res && res.error) || 'Could not save edit');
      }
    });
  }

  // A new edit's anchor: the whole block it marks, quoted as the file (or
  // the commit message) now reads.
  function anchorFor(block, origText) {
    const snippet = normWS(origText).slice(0, 600);
    if (!isDocBlock(block)) {
      return { path: '(commit message)', snippet, context: '', wholeBlock: true, heading: 'Commit message' };
    }
    const section = block.closest('section[data-path]');
    return {
      path: section ? section.getAttribute('data-path') : '',
      snippet,
      context: '',
      wholeBlock: true,
      heading: headingBefore(block),
    };
  }

  // ——— rendering stored edit threads in place ———
  // An unfinished [Edit] thread whose original text still matches a block of
  // its path re-strikes that block. A commit block is plain text, so its
  // text+del segments reproduce it verbatim; a card's block keeps its inline
  // markup and git's added words, its removed words gone inert, with the
  // marks put in where they stand (markSegmentsInPlace).
  // Pending (un-sent) edits wear the amber/rose marks; sent ones slate.
  function decorateEditThreads(threads) {
    for (const [el, html] of decorated) {
      el.innerHTML = html;
      el.classList.remove('rv-edit-decorated', 'rv-edit-pending', 'rv-edit-waiting', 'rv-edit-revisitable');
    }
    decorated.clear();
    decoratedState = new Map();
    revisitInfo.clear();
    for (const t of (threads || [])) {
      if (threadHasBeenAnswered(t)) continue;
      if (t.anchor_status === 'lost') continue;
      const first = t.messages && t.messages[0];
      if (!first || (first.author || 'user') !== 'user') continue;
      const parsed = parseEditEnvelope(first.body);
      if (!parsed || parsed.kind !== 'merged') continue;
      const original = parsed.segments
        .filter((s) => s.kind !== 'ins')
        .map((s) => s.text).join('');
      const block = blocksFor(t.anchor && t.anchor.path).find((b) => !decorated.has(b)
        && (!session || session.block !== b)
        && normWS(newSideText(b)) === normWS(original));
      if (!block) continue;
      const cleanHtml = block.innerHTML;
      const pending = !io.threadNeedsSend || io.threadNeedsSend(t);
      const userOnly = (t.messages || []).every((m) => (m.author || 'user') === 'user');
      if (isDocBlock(block)) {
        inertDeletions(block);
        if (!markSegmentsInPlace(block, parsed.segments, pending)) {
          block.innerHTML = cleanHtml; // the card carries the edit's diff instead
          continue;
        }
      } else {
        block.textContent = '';
        for (const seg of parsed.segments) {
          if (seg.kind === 'text') block.append(document.createTextNode(seg.text));
          else {
            const el = document.createElement(seg.kind === 'del' ? 'del' : 'ins');
            el.className = seg.kind === 'del'
              ? (pending ? 'md-pending-del' : 'md-sent-del')
              : (pending ? 'md-pending-ins' : 'md-sent-ins');
            el.textContent = seg.text;
            block.appendChild(el);
          }
        }
      }
      decorated.set(block, cleanHtml);
      block.classList.add('rv-edit-decorated', pending ? 'rv-edit-pending' : 'rv-edit-waiting');
      // Pending and wholly the user's → clicking back in re-enters the edit.
      // The note seeds only from the two-message shape (envelope + note);
      // follow-up comments are conversation, not the note.
      //
      // Revisit (and its dissolve-is-discard exit) only while the thread is
      // wholly un-sent — the same rule Discard follows everywhere, enforced
      // store-side too. A SENT edit still pending after a relaunch is amber
      // (pending) but sealed: a send covered it, so re-entering it in place
      // would rewrite words the agent has; a follow-up is the vehicle there.
      const whollyUnsent = io.threadWhollyUnsent ? io.threadWhollyUnsent(t) : (pending && userOnly);
      if (pending && userOnly && whollyUnsent) {
        block.classList.add('rv-edit-revisitable');
        revisitInfo.set(block, {
          threadId: t.id,
          cleanHtml,
          note: (t.messages || []).length === 2 ? String(t.messages[1].body || '') : '',
        });
      }
      decoratedState.set(t.id, block);
    }
    return decoratedState;
  }

  function bind() {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKeydownCapture, true);
    document.addEventListener('mousedown', onDocMousedownCapture, true);
    document.addEventListener('mousemove', onGapHover);
  }

  return {
    bind,
    decorateEditThreads,
    decoratedBlockFor: (threadId) => decoratedState.get(threadId) || null,
    isEditing: () => !!session,
    // The block a click armed, which a typed character comments on.
    armedBlock: () => (armed && armed.block && document.body.contains(armed.block) ? armed.block : null),
    // A Send from outside the editor (the three columns' bar, the terminal's
    // composer beside the page): the open edit goes as its own Enter would,
    // and the rest that waits with it. False when no edit is open.
    send: (opts) => { if (!session) return false; commit(true, opts || {}); return true; },
    // The page is going (web-viewer-preload.js, rv-rest): an open edit rests
    // as a click away rests it. The store's write, or null with none open.
    rest: () => (session ? commit(false) : null),
    drop,
    blockForRange,
    editFromComment,
    // The page opened a comment on all of a card block it armed: that
    // comment offers no To edit, as one on an armed commit block does not.
    commentingOn: (block) => { blockComment = block || null; },
  };
}

module.exports = { createCommitEditController, COMMIT_BLOCK_SEL, newSideText };
