# Markdown Viewer — Direct Editing Design

Decisions from design discussion, 2026-07-10. Companion to `md-viewer-discovery.md`
(current comment/refresh architecture) and `review-comments-design.md` (review viewer).

## Philosophy

User edits express intention; they are not final text. Typing a change directly is
the cheapest way to show the agent what you want, cheaper than describing it in a
comment. The agent interprets the edit, fixes grammar/spelling/fragments, adjusts
surrounding text for consistency, and preserves the user's meaning and voice.

Consequences that drive everything below:

- The user's words on screen are a gesture; the file on disk is truth.
- The agent is the interpreter for every ambiguity, including edit conflicts.
- The trust loop requires the user to see, effortlessly, how the agent handled
  their intent. Recovery from misinterpretation is just another editing turn.

## Layout: flip-paged spread

Two facing pages of one continuous text, while each holds a line of 66
characters or more (`PAGE_LEAST`, the column's floor, below), which is from
about 1183 points across; in a narrower window one page, at its measure in
the middle, turned by itself (`pagesWanted`; its count is pages, not
spreads). Until 2026-12-21 the two pages narrowed with the window, to 52
characters a line at 960. Reading order inside a
spread is left page then right page, with ~1.5 overlap lines repeated at the
seam. The only motion is the flip: a wheel/trackpad gesture or
PageDown/ArrowDown/Space (PageUp/ArrowUp/Shift+Space back, band-focused)
advances a whole spread — 2× page advance, which repeats the seam overlap
across the flip so the new left page continues the old right page. Continuous
scrolling was the old spread's failure: small scrolls animated text without
revealing anything new. Pages are viewport-relative (a flip is scrollBy, no
global page grid), so live agent updates preserve position exactly as a
scroll view would.

Measure: 66ch at 17px Charter/Georgia (~75 chars/line) per page.

Keep-together: a thread card or resting row is one unit (its messages, its
Reply, its composer), so unlike a paragraph it is never cut by a page edge.
A box that would straddle a page top gets a blank spacer before it, in both
article copies, moving it whole onto that page; the page before ends above it
(the bottom trim treats a box like a line), leaving a blank tail the way a
book moves a figure. Seating is computed from the current page top downward
against the live grid; boxes above the page top keep the spacer they last got
(recomputing them would move the reader's top line), with heights remembered
by box key so a re-render restores them verbatim. A box taller than a page
splits on its lines like text. The card hosting an open reply composer is
fitted onto its page by scroll instead, the comment bubble's precedent, so a
growing reply never throws the card onto another page; the other copy carries
a blank of the composer's height so the facing page keeps lining up.

## Mode dispatch: the first key decides

Commenting and editing share the existing target gesture (click a block, or
make a selection) and the first keystroke routes by class, matching the
behavioral asymmetry of agent-assisted writing: comments begin with words;
edits begin with removing something. Today's comment flow survives verbatim —
zero regression.

The rule is one sentence: letters and digits comment; every other key edits
at the caret; the caret is where the mouse clicked; Esc cancels.

- A letter or digit → comment composer, seeded with it (today's path). Paste
  shortcut → comment seeded from the clipboard (unchanged). Digits joined the
  comment class on 2026-09-07: an aside opens with a count ("3 issues:") as
  naturally as with a word, and typing a digit into the document — the rarest
  edit, since edits begin by removing something — stays one arrow key away
  (arrows enter the editor without inserting).
- Any other key → the block editor opens with the caret at the click position,
  and the key applies its normal editing effect: Backspace/Delete deletes (a
  live selection deletes as in any editor), punctuation/space insert, arrows
  move the caret without mutating, Enter is a newline.
- Space/arrows/Page keys flip only while nothing is targeted; a click hands
  them to the editor.
- Entry keys split by whether they mutate: Backspace/Delete and punctuation
  apply their edit immediately (high-intent keys); Enter,
  Space, and arrows enter the editor without inserting (a stray Enter must not
  split a paragraph; a stray Space must not sprinkle whitespace). Inside the
  editor every key is normal.
- Stray-edit safety is layered undo, never an arming keystroke (which would
  re-tax the fast path the dispatch exists for): entry is loud (the block
  visibly swaps to source), Esc reverts the open editor session, Cmd+Z works
  inside, and every surviving hunk stays a visible amber bar + discardable
  card until Cmd+Enter — a stray never touches disk or the agent.
- Typing a letter or digit over a selection comments on it (today's flow,
  preserved).
  Replace-by-typing is therefore deliberately two-step: ⌫ deletes the
  selection as an edit, then type. Double-click keeps its native meaning —
  select a word — which composes: double-click + ⌫ deletes that word as an
  edit; double-click + letter comments on it. The one-step reflex has a
  recovery: ⌘E in the composer converts the card to an edit (see "Edit
  instead", 2026-08-30).
- Only unmodified keys dispatch; Cmd/Ctrl chords pass through (copy, search,
  send). "Letter or digit" = ASCII a–z, A–Z, 0–9: an accented or CJK
  character is text being typed into the document, so it edits; IME
  composition never dispatches mid-composition.
- Esc keeps its ladder: cancel the editor/composer, then clear the target,
  then roll the band up.
- The hint teaches the split: "letters and digits comment · other keys edit".
  Until the
  editor opens there is no visible caret; the click position is held
  invisibly and materializes as the caret on the first editing key.

Editor mechanics (unchanged from the earlier design): Obsidian-style live
preview per block — the block swaps to an inline editor showing its markdown
source, styled to match; all other blocks stay rendered; re-render on exit.
The `data-source-start-line`/`end-line` map makes the swap exact. No
contenteditable over the whole article, no HTML→markdown round-trip. Inside
the editor every key types; Enter is a newline.

The read-only toggle from the earlier draft is dropped: printable strays now
route to a composer (no mutation), so the only mutating stray is ⌫ on a
selection, which is visible, pending, and revertible.

## Pending batch

- At turn start the viewer snapshots the source as **baseline**.
- As the user types, a line diff against baseline (reuse `getLineDiffOpcodes`)
  groups contiguous changed regions into **hunks**. A hunk is the unit of
  pending work: one card, one `[Edit]` in the envelope.
- Cards are recomputed net diffs, never event logs: repeated edits to the same
  passage stay one card; a manually reverted edit makes its card disappear;
  structural edits (paragraph split/merge) stay one contiguous hunk.
- Queued comments join the same batch.
- A comment placed on a dirty hunk automatically becomes that edit's note
  (`[Note]` nested in `[Edit]`); on a clean block it is an independent
  `[Comment]`. No user-facing distinction to choose.

## Margin UI

(Written for a single-column layout; the flip-paged spread consumes wide-window
margins, so annotation placement is reopened — see Open questions.)

- **Right margin**: one card per hunk (mini-diff, add-note, discard) and per
  queued comment, aligned with its block. Discard on an edit card reverts the
  block to its before-text.
- **Inner gutter**: thin change bars hugging the text edge. Amber = pending
  edit; agent-change color = agent wrote here.
- **Pill** (bottom corner, exists only while the batch is non-empty):
  "2 edits, 1 comment · ⌘↩ send". Click opens a jump list of all pending items
  (margin cards are only visible when their block is on screen).

## Highlighting

- The user's own pending edits get no in-text highlighting; the margin bar and
  card carry the state. Hovering bar or card may flash the changed ranges.
- Agent changes: keep the transient pulse, then settle to a margin bar with
  ranges shown on hover. No persistent in-text highlights (current settled
  highlights are distracting).
- After handoff, highlight only where the agent's result deviates from the text
  the user submitted. No highlight means the user's words survived verbatim.

## Pending presentation, envelope, and the two-sided clock (2026-07-11 pm)

Revisions after living with the first editing build; supersedes the
mini-diff-card idea and parts of Pending batch / Margin UI.

- **Pending edits render in place, on the rendered text.** When the mapping
  is exact (rendered text equals the new source line — plain prose, the
  dominant case), the block stays typeset with deleted words struck in place
  and inserted words marked amber; sent-but-unconsumed edits show the same
  decoration in slate. Markup-heavy lines, structural hunks, and conflict
  leads fall back to a source-mode diff box (accepted fallback, 2026-07-11).
  A live preview inside the open editor shows the merged diff from the
  first keystroke.
- **Edits have no cards.** The in-place diff carries a micro-action strip:
  undo (revert this hunk) and note (a small composer; the text rides the
  edit's thread as a second message at send — [Note] realized through
  threads). Undo ladder: Esc = open editor session; `↶` = one hunk (the
  live pill and the resting mark share this glyph). Comment drafts stay one card per comment, restyled
  into the thread-card family (amber draft accent, per-card ✕,
  click-to-re-edit).
- **One send.** Composer Enter, the pill, and ⌘↩ are the same action:
  send everything pending — hunk threads plus comment drafts — as one turn.
  "Send all (N)" counts both kinds. The comment footer (count + Discard in
  the band bar) is retired; the pill is the only aggregate.
- **Envelope = the same representation.** Inside [Edit], intra-line
  modifications are merged text with <del>/<ins> tags (the agent sees the
  change at its position: "The polling <del>utilizes</del><ins>uses</ins> a
  timer"); structural hunks keep -/+ line blocks. Viewer rendering and
  envelope come from one word-diff pass.
- **The clock becomes two-sided.** The store gains `agent_seen_turn`,
  advanced by the agent (via the tool below) as it consumes turns. It
  drives clearing in the agent→user direction, symmetric to collapse in the
  user→agent direction: sent in-place diffs keep a "sent" tint until
  `agent_seen_turn` covers their turn, then their blocks return to rendered
  text — the user watches edits get consumed. It also substitutes for the
  per-thread `read` stamp when an agent skips it (turn ≤ agent_seen_turn ⇒
  ingested).
- **Incremental consumption tool** (agent-threads, and the md+script pairing
  in the kits): one verb — enumerate the messages with turn > agent_seen_turn,
  and advance the baseline to the store's current turn in the same atomic
  write. Enumeration IS advancement: separate bookkeeping gets skipped
  (validated — the cold agent skipped the read stamp), fused behavior
  always happens. Premature advance (agent dies after enumerating)
  degrades gracefully: the baseline is the attention cursor, never the
  work queue — open status keeps the threads in every pointer count, and
  the doc already holds the edits. Peek-without-consuming = read the JSON.
  The baseline lives in the store, so it survives agent compaction,
  restarts, and agent swaps; concurrent user activity lands in the next
  enumeration (turns are atomic consumption units). Runbooks reference the
  tool only once it ships.

## Threads (2026-07-11; supersedes parts of Highlighting and Handoff)

The review viewer's thread model extends to the md viewer. Full consistency
between the two viewers wherever it makes sense, sharing code.

- **Ambient vs engaged.** Unengaged agent changes stay ephemeral: pulse, then
  a single-shade gutter bar (age shades are dropped — a shade ladder can't be
  decoded by a reader; retention window unchanged). Anything either side makes
  conversational is a thread: a user edit or comment always starts one; a
  barred agent change can be promoted to one (the change record's
  before/after becomes the opening content). Bars are the pre-thread state.
- **Store**: hidden sidecar next to the doc (`.<name>-comments.json`), same
  schema as the review store (version / threads / anchor / status / messages)
  plus two shared additions: `title`, and the `turn` logical clock — a
  store-level counter of user send-batches, viewer-ticked, stamped onto every
  message at write time. Same IO discipline: main is the sole viewer-side
  writer (atomic tmp+rename, per-path lock, filename-guard generalized); the
  agent edits the JSON directly, append-only.
- **Titles**: the agent names an edit-born thread while processing the turn
  (short intent summary). Collapsed-line fallback ladder: `title` → anchor
  snippet → "User edits".
- **Collapse is derived from the logical clock; md has no resolve.**
  Collapsed = answered where the latest agent reply's `turn` is below the
  store's current `turn` (the user sent a later batch — action is the proof
  of attention; wall-clock "seen on screen" stamps false positives whenever
  the user is away). `open` never auto-collapses. A session-local override
  expands or folds any thread by hand; the clock catches up at the next
  send. A follow-up IS the reopen — no separate action, no resolved state:
  nothing consumes it (pointer counts open only; the agent works open only;
  collapse is the clock's). Review keeps its explicit resolve until
  unification, where the clock is expected to absorb it too.
- **Send protocol unifies on review's**: pointer + open-thread count into the
  PTY; content lives in the store (md's inline envelopes existed only because
  md was storeless). The edit envelope becomes the thread's first message.
- **The host introduces the document.** Review's loop starts agent-side (an
  action verb, `@produce-review.md`), so the agent knows where things live;
  the md loop starts host-side (the user clicked an md). The pointer therefore
  carries the entry document's path, the store path, the open count, and the
  resolved runbook path. Every host-resolved runbook follows the same
  nearest-wins rule (the nearest-`commit-message.md` convention): start in the
  governed document's directory and walk its direct ancestors, so a repo can
  vendor its own copy. Exact fallbacks then check inside the session's current
  repo, beside that repo (the sibling agent-repo layout), and finally `$HOME`.
  For md threads the relative runbook is `agent-threads/md/user-intent.md`. The
  runbook is a required install: no hit anywhere fails the send fast with an
  actionable error — no inline protocol fallback (it would mask the broken
  install and fork the contract).
- **Anchors**: md threads use the prose snippet anchor (snippet / context /
  heading). No generator exists for md, so the md viewer stamps
  `anchor_status` (ok / moved / lost) itself on refresh.
- **Rendering**: collapsed threads are review-style inline disclosure lines
  after the anchored block (proven default; the margin question stays open).
- **Shared-code targets**: store IO + lock; schema + lifecycle + collapse
  rule; one agent round-trip protocol doc covering both viewers; thread-card
  renderer as a shared module bundled into both hosts (the comment-ui
  pattern); one snippet-match core behind both anchor flavors.

## Handoff

Cmd+Enter anywhere (or the pill's Send button) ends the user's turn. Empty batch
= no-op. Closing the viewer with pending edits prompts keep-or-discard.

Sequence:

1. **Rebase** — read the fresh file; re-anchor each hunk (see Conflicts).
2. **Write** — apply clean hunks to the fresh content, write the file once.
   Sending is the save; there is no separate save step.
3. **Inject** — one envelope into the PTY (bracketed paste + CR, same path as
   comments today): all hunks with notes, plus independent comments, in
   document order, then the standing instruction block.
4. **State flip** — tray clears, amber bars turn to a "sent, awaiting agent"
   tint, refresh unblocks. The agent's follow-up write comes back through the
   existing poll; deviation highlighting closes the loop.

Envelope sketch:

```
I edited the markdown document directly:
<filePath>
Section: Setup > Install

[Edit]
- old text of the hunk (with a line or two of context)
+ new text
[Note]
optional clarifying note
[/Note]
[/Edit]

[Comment]
independent comment, quoting its target as today
[/Comment]

My edits express intent, not final wording. Re-read the file from disk, then
fix grammar and spelling, complete fragments, and adjust surrounding text for
consistency. Keep my meaning and voice.
```

The trailing instruction block is a default template shipped by agent-term,
overridable per project (e.g. `.agentterm/edit-instructions.md`). "Re-read the
file from disk" defends against the agent rewriting from a stale in-context copy.

## Conflicts (agent writes during the user's turn)

A conflict is a referent question — does the passage the user gestured at still
exist? — and the agent resolves it. There is no merge UI, no conflict dialog.

- **During the turn**: freeze the view (extend the existing refresh-blocking
  state to the whole dirty period). If the file changes underneath, the pill
  notes "agent updated the file · reconciles on send". The CLI agent cannot be
  paused; freezing the view is the honest form of "agent backs off".
- **At handoff**, per hunk:
  - Referent intact (agent edited elsewhere): apply the user's text to the
    fresh content and write. Silent, and the common case.
  - Referent changed or gone: do not write the user's text. Ship the hunk as an
    intent-forward: "I edited this passage while you were revising it — my
    change was old → new; apply that intent to the current text." The agent
    re-reads the file and merges semantically.
- **Write race**: stat immediately before the handoff write; if mtime moved,
  re-rebase once.
- Comments need nothing: they quote their target text, so they survive rewrites
  by construction.

## Build inventory

New:
- Single-column layout (replaces spread).
- Per-block inline editor swap + caret placement from click position.
- Baseline snapshot + hunk computation + margin cards + pill.
- `write-markdown-file` IPC path (main currently only reads/stats).
- Edit envelope in `markdown-annotations.js`; instruction template + override.
- Rebase-at-handoff (anchor relocation reuses `resolveChangeRecordAnchor`-style
  matching).
- First-key mode dispatch (letters keep today's comment path; every other
  key routes to the block editor at the click caret).

Reused as-is: block anchoring/source map, comment composer and envelope
vocabulary, batch queue concept, PTY injection path, stat-gated polling,
line-diff and change-record machinery, scroll preservation.

## Sequencing (revised 2026-07-11; layout and highlighting shipped)

Unify by layer, not all at once. The contract (`~/agent-threads/contract.md`) is
already shared and keeps parallel UIs from diverging semantically. The store
plumbing is shared from day one — main's store IO (atomic write, per-path
lock, sole-writer) is proven utility reused as-is, not a new abstraction.
The UI is built md-first and unified last: a shared thread-card module
designed now would abstract from one real implementation plus a paper
design — wrong seams. comment-ui.js is the precedent: share after two real
uses prove the shape.

1. Store plumbing: generalize the store IO filename guard to the md sidecar;
   create-on-first-thread; schema with the turn clock.
2. Comment threads round-trip: the comment gesture writes a thread instead
   of an inline envelope; pointer send with the fail-fast runbook check;
   validate end to end with a live agent. — DONE, validated 2026-07-11 in a
   two-round cold run by a different vendor's CLI at low effort: turn clock,
   open counts, both anchor shapes, titles, snippet updates, append-only,
   reply-without-edit, one-line hand-backs all correct; it even verified a
   factual comment against the codebase before editing. Known lenience:
   the read-stamp is skipped by fast single-pass agents, and agent `ts` may
   be fabricated (nothing load-bearing reads ts; ordering is `turn`).
3. Thread rendering in the md viewer: inline cards, disclosure lines,
   turn-clock collapse. Validate in daily reading.
4. Editing core: first-key dispatch, block editor, pending batch, handoff
   with conflict rebase — edits land as threads in the proven pipeline.
5. Unification pass: extract the shared thread-card renderer and collapse
   rule (comment-ui pattern); port the review viewer onto them — review
   gains titles and the turn clock.

Comments precede the editor deliberately: they exercise the entire new
pipeline (store, pointer, protocol, rendering, collapse) with zero editor
complexity.

Steps 1-4 are done and validated. Next, in order:

6. **Edit on rendered text** — SHIPPED 2026-07-11 pm. Mappable blocks
   (paragraphs, headings — the same whitespace-elastic precondition as
   in-place decoration) edit directly on the typeset text via
   contenteditable; markup-heavy blocks keep the source textarea as the
   honest fallback. The entry key acts at the click caret; from there
   the browser owns typing (IME included). Write-back runs the
   decoration mapping in reverse (wsProfile), preserving untouched
   soft-wrap points and the heading marker. Enter or clicking away
   commits; Esc reverts (Esc now cancels the innermost active thing
   before the band may hide). Plain text only: paste is text-only;
   rich/structural inputs and ⌘B/I/U are blocked. v1 notes: no live
   in-block diff while typing (the diff appears typeset in place on
   commit); edits at multiple spots in one session merge into one
   region, so soft wraps inside it become spaces (markdown-identical,
   larger hunk than intent — revisit if agent diffs get noisy).
   Validated headless (36 jsdom checks) and in the real app (native
   typing, Esc, fallback, disk write-back).
7. Change-bar falloff on the turn clock (below).
8. The agent-threads enumeration tool (two-sided clock; enumeration
   advances the baseline).
9. Unification pass with the review viewer (step 5 above).

## Pending actions: active shows, resting folds (2026-07-11 pm)

One grammar for every pending thing, edit or comment: the ACTIVE thing
shows its actions; the RESTING thing is minimal; a click resurrects.

Clicking a block holds the click position and now surfaces it as a
blinking caret in the reading ink, so the edit start point is visible
before you type (letters still comment; the caret marks where any other
key begins the edit). It is an empty span between text nodes — no text,
so it never perturbs offsets or search — and lives only while the block
is the active target, cleared when the target clears or editing opens.

While an edit is live, a small pill is pinned to the active pane's
corner — a labeled `Send ⌘↩` (`Ctrl↩` off-mac) plus a `↶` undo (the same
glyph the resting mark carries; see the glyph rule below). It is
pinned (absolute in the pane), NOT inline after the block: the pane's
`overflow: hidden` clipped the inline strip whenever the edited block
sat near the pane bottom, so the indicator vanished exactly when it was
needed. Its presence is itself the "you are editing" indicator, and the
labeled Send both indicates and finishes the turn. The affordance teaches at the moment attention is on
the edit, so the committed state needs no standing chrome.

Committed edits rest as the decoration alone — the amber marks are the
indicator; going back to a pending edit is the rare act and pays one
click. Clicking any change mark — struck OR inserted — expands the
action strip under that block; clicking the block's live text edits
again; clicking elsewhere folds. Contention resolved this way by
decision (2026-07-12): the marks are the uniform handle so every edit
(including a pure insertion) is reachable for undo/note, and a
word-edit leaves ample live text to re-edit from; the cost is you
click adjacent live text rather than into your own insertion to keep
typing. A hunk with a note leaves a small `❝` mark so the note cannot
silently vanish. The source box follows the same rule (click the box
for its actions).

Open refinement: a SELECTION comment's `❝` mark lands after the whole
block, which for a long wrapped paragraph is far from the highlighted
selection (the yellow highlight is the near signal; the mark is only
the reopen handle). Anchor the mark to the selection's line if the
disconnect bites in daily use.

Queued comments follow the same grammar: the composing card is the
active state; clicked away, the draft rests as a small `❝` after its
block (hover reads it back), and clicking the mark reopens the composer
— where editing, sending, and discarding live. Click-away commits
what's in the box: text queues, empty discards (emptying a reopened
draft IS the delete; the mark carries no ✕). Esc restores instead.

Change vocabulary is track-changes: deleted text is struck through
(rose), inserted text is a colored underline (amber), NOT a solid fill
— a fill collided with the comment selection highlight (yellow), so an
insertion read as a comment. Underline vs solid fill keeps edit and
comment unmistakable. The `❝` marks (queued comment, edit note) are
small amber pills, not bare glyphs, so they read as controls rather
than a quote character in the prose.

The strip's actions are glyphs with hover explanations — long-term
chrome must not contend with the document's own words (the collapse-
glyph rule): `❝` note, `↶` undo, `⌘↩` send. `↶` also serves the live
pill's take-back (above): whether the edit is still in-progress or
already committed, the user sees one revert glyph with one outcome. (An
earlier `✕`/`↶` split named discard-draft vs revert-applied as different
acts — a maker's distinction the user doesn't share.) The sent chip
("sent · awaiting agent") stays words for now — a status, not an action.

## Change bars for agent-change age (2026-07-11 pm)

The green gutter bars were never removed — what we dropped was the
multi-shade age palette (unreadable as a code). Current mechanics: every
observed agent refresh diffs old vs new doc; changed blocks get the
single-shade green bar plus a ~9s pulse; hover reveals the exact changed
ranges; a deletion marks both flanking blocks. A bar batch ages by one
per subsequent observed refresh and falls off after two — falloff is
wall-time-free but keyed to the agent's write cadence.

Decision: keep the bars (threads mark the conversation; bars mark
unreviewed agent deltas — for a large multi-block agent change they are
the cheap what-moved scan) and move falloff to the logical clock for
the same reason collapse lives there: batches accumulate across any
number of agent writes and shift one level older on the user's next
send-batch (the turn tick is the "I acted on this state" signal), not
after N further writes that may land before the user ever looked.

Age shows as three levels. At 3px the hue barely reads, so lightness
carries the age: it climbs in even steps (L 33 → 58 → 78) while
saturation drops (68 → 40 → 32), keeping a fresher bar the louder one.
The hue nudges enough that each level is nameable too: this turn
`#1b8d4c` (green) → one send ago `#69bfa2` (sea-green) → two sends ago
`#b5d9d0` (mint, almost page), then gone. One green family that fades
into the page; amber stays pending, slate sent, rose deletion, blue
links. Tuned for normal vision by decision (2026-07-11): CVD users
customize the ramp later.

Earlier cut A (green → teal → grey-green) receded hue and intensity
together but read as unrelated colors — its teal was as loud as its
green, so the fade broke. B (single green, lightness only) read cleanly
but flat. Green ladder+ keeps B's even lightness ladder and adds a
nameable hue per step; chosen against variants at real 3px on both band
grounds (2026-07-12).

## Runbook missing: send anyway (2026-07-12)

The shared runbook resolver walks nearest-first up the governed document's
direct ancestor chain, then checks inside the session's current git repo,
beside that repo, then `$HOME`. The repo fallbacks support both layouts for an
agent-related repository: vendored (`product/agent-threads/`) or sibling
(`product/` beside `agent-threads/`). Stable deduplication prevents a fallback
copy from overriding the same path found nearer. If every candidate is
missing, the send preflights before writing anything and presents a native
"Send anyway / Cancel" dialog. Send anyway pastes the pointer without the `per
{runbook}` clause (the agent works from the store alone); Cancel leaves the
document and store untouched. The ack is never cached — every send re-scans,
so a later checkout/vendor is picked up and a still-missing runbook prompts again.
Preflight precedes the document write so Cancel is truly a no-op.

## Resting annotation row (2026-07-12)

A comment and an edit's note rest as the same thing: one low-profile
bordered line, no fill (a fill reads as an inserted code/callout block).
Detail and actions reveal on click. The left-accent carries type — slate
comment, green edit note, amber unsent draft — and the text truncates to
the line. This unifies what were two heavier forms: the comment thread card
and the boxed source-diff.

- **Comments default to the row.** `isThreadCollapsed` flipped: a thread
  rests collapsed and expands only while the agent's newest reply is fresh
  (its turn ≥ the store turn, i.e. before the user's next send), or on an
  explicit click. The card is the click-revealed detail, not the resting
  state.
- **An edit shows only its note.** The change itself is already in place
  (struck/inserted text, inline or block-level), so the row doesn't re-show
  the diff — it carries the note, the one thing not otherwise visible. No
  note, no row: the decoration is the whole resting mark, and clicking the
  struck text reveals the strip (which offers add-note / undo / send).
- **Non-mappable edits render as block-level track changes in place** — a
  removed line/chunk stays typeset and struck (rose) where it was, a
  replacement's new lines follow marked (amber underline), until the agent
  accepts and it vanishes. No box, no row: the strike/underline is the
  resting mark, the whole ghost is the click handle for the strip. This is
  the word-level strike/insert idiom raised to the line/block granularity,
  so a whole-line delete reads the same as a deleted word. Large structural
  rewrites are rare on this surface by design — they go to the agent as a
  high-level comment — so the multi-line ghost stays a light fallback.
- **A note is the only thing that gets a standing row** (amber). Every
  edit's own resting mark lives in place; a deletion marks the text struck,
  never a separate line.
- Fixing this surfaced a latent bug: Space in a band composer page-flipped
  instead of typing (the doc-level flip handler didn't exclude focused
  fields), so notes and replies silently lost their spaces. The flip guard
  now skips editable targets.

## The frozen-document suggestion model (2026-07-12)

The target the cases above converge on: direct editing is a suggestion
overlay on a document whose structure never changes. One rule — you mark,
the agent restructures.

- **Delete = strike in place.** Removed characters stay visible, struck
  (rose), until the agent accepts. Striking a whole block is how you say
  "remove this block": the block stays present and fully struck, so nothing
  empties or vanishes mid-edit.
- **Insert = mark in place.** New characters show marked (amber underline),
  inline.
- **Structure is immutable.** No structural gestures — split, merge, retype a
  paragraph as a heading, add a block. Those are creative changes the agent
  makes from a high-level comment. Content deletes/inserts apply directly, and
  a fully-struck block materializes as a real removal (its lines dropped), so
  no empty block, all-spaces line, or empty heading ever reaches disk or the
  agent — it never has to keep a placeholder char.
- **Representation is the crux** (the choice that makes the above hold): a
  change is marks over the frozen original, turned into text only at send. A
  rewritten source that gets re-rendered empties a fully-struck block and makes
  it vanish; overlay-on-original cannot hit that edge.

Status: the fully-struck-block edge is closed (it strikes in place). The full
inversion — render the pending view from the baseline and overlay every edit's
marks, retiring the working-source diff/ghost machinery for one strike/insert
path — is the remaining refactor. A live strike-on-delete editing surface (vs
today's free-edit-then-decorate) is optional polish on top.

## One composer for edits and comments (2026-07-13)

An edit is another form of comment, so it wears the comment's chrome. A comment's
body is its text; an edit's body is its in-place diff, so the same textarea
carries the comment's body for a comment and the edit's optional note for an
edit. The apparatus is `createComposer` inside the comment-card bubble, with Undo
and Send where a comment has Cancel and Send.

The control is **one thing across the edit's whole life** — the same bubble while
you make the edit and when you revisit it. Editing a block shows the bubble inline
under it (note field + Undo + Send); the edit commits only when focus leaves the
whole apparatus (block + bubble), so you can move between the text, the note, and
the buttons freely. A note typed while editing rides onto the committed hunk (by
line span) and surfaces as the resting note row. There is no separate floating
live-edit pill.

- **Resting:** every annotation rests with one bordered line, for full
  consistency. A comment carries its first line; an edit carries its note; a bare
  edit shows a muted "Add a note" prompt — still a standing, discoverable handle
  to its control, and honest (it shows the empty note slot, never re-shows the
  diff). All are first-line, whitespace-collapsed, ellipsis-trimmed the same way.
  (This retires the earlier "no note, no row" rule: an edit's in-place diff is its
  content, the resting line is the consistent handle on top.)
- **Attended (making or revisiting):** the same composer bubble; the note is the
  textarea, saved live as you type.
- The old two-step glyph strip (❝ to add a note, then a separate composer) and
  the floating pill are both retired — the composer is the control.

The requirement difference the design leans on: an edit's content is in the
document (its marks paginate like text), so only its **controls** float freely; a
comment's and a note's content lives nowhere else, so it is **content** that must
stay anchored and visible. Open: near a page's bottom edge the inline bubble and a
comment mark still clip (the spill). Controls may float; content must stay
visible — the spill fix should keep content spill-safe, not chase pill/inline
symmetry.

## Edits and comments coexist on a block (2026-07-13)

An edit and a comment on the same block now work together: the edit decorates in
place, the comment rests as its mark below, and the edit stays rollback-able.
The bug was that `layoutSpread` freezes whenever a comment is queued (its
`innerHTML` rebuild would wipe the queued marks), so committing or revealing an
edit on a commented block never rendered — the change landed as plain text with
no decoration, sendable but neither shown nor undoable. `relayoutThroughQueued­
Comments` rebuilds anyway and re-anchors each queued mark onto the fresh DOM by
its stable `anchorId`; the edit commit/revert path and the strip toggle both use
it. Queued marks re-anchoring by id is the same move the review viewer uses for
orphaned comment threads.

## In-place decoration for markup lines (2026-07-13)

A user edit is a **known, per-block change**, tracked as such — not rediscovered
by a source line-diff (that is reconciliation's job, for the black-box case of
the agent rewriting the file). The block's rendered text before any edit is
captured **in context** at edit time (`state.editRendered`, keyed by the block's
current source, first-original-wins across re-edits). Decoration diffs that
captured original against the live block and strikes/inserts in place — precise
by construction, single-block by construction. So deleting one word strikes just
that word, even on a `code`-bearing line (the code keeps rendering as code), and
even in a list item where a reconstructed re-render slipped and over-struck the
whole phrase. The source stays only for the agent envelope; reconciliation keeps
its own line-diff + change bars, unshared.

The del/ins the user sees is the natural form of the record (strike = delete,
mark = insert, replace = both). It's derived once from that single captured-vs-
live diff rather than tracked keystroke-by-keystroke: a live strike-on-delete
surface would be exact on intent but a much bigger build, and it can't work for
the markup path at all (a `<textarea>` can't carry inline marks), so the derived
diff is the uniform, simpler model. Falls back to re-rendering the reverse-
applied block only when no capture exists (e.g. an external change). Trailing
whitespace is normalized (a detached render ends in a newline the live block
trims). The ghost remains only for what genuinely can't map to one block:
multi-block spans, whole-block deletions, and pure-syntax edits.

## Strike-in-place editing (2026-07-13)

The rendered editor now edits by striking, not removing: `beforeinput` is
intercepted so a delete wraps the target in `<del>` (never removing it), a
keystroke inserts marked `<ins>`, deleting your own insertion removes it, and a
selection-delete strikes the whole selection. Structure can't change — no new
blocks, no cross-block deletes. This is the "edit is a comment" model made
literal (validated first as a standalone prototype): the marks *are* the edit,
so there's no diff to derive and nothing to reconstruct — the source of the
imprecise `s<del>ingle s</del>ource` boundary.

The exact marks survive commit via an **overlay**: on commit the block's marked
inner HTML is snapshot (`state.blockOverlays`, keyed by the block's new source)
and re-applied verbatim on every render, overriding the captured-original diff
path. So a struck `single ` stays `single `, not a re-derived boundary. The
working source and hunks still drive send and refresh-gating; only the
decoration is now the overlay. Programmatic / source-textarea edits with no marks
fall back to the diff path (which is why the jsdom tests, which set `textContent`
directly, stay green).

The agent envelope now ships the **exact marks** too. A strike-in-place edit's
`[Edit]` body is the block's overlay in rendered form — the passage with
`<del>`/`<ins>` where you struck/added, markup tags dropped — so it reads
`<del>single </del>source` rather than the re-derived `s<del>ingle s</del>ource`.
The user marks intent on what they see; the agent maps it to the source and
decides how it lands (edit is a comment, the agent interprets). Without an
overlay (a source-textarea or programmatic edit) it falls back to the derived
source diff. The runbook (`agent-threads/md/user-intent.md`) is updated to match: the
marks are over rendered text, the edit is not pre-applied, apply it to source.

The spill has a first fix: when an active edit control (live or revealed) sits
below the fold of the primary page, `ensureVisibleInPane` scrolls it into view —
controls may float, but this content stays visible. Scoped to the primary page
(the secondary is transform-positioned); resting marks near a page edge still
wait for the flip.

Still remaining: the secondary-page / resting-mark side of the spill. (The
working-source/diff path has since been retired — see the freeze-source section
below.)

## Turn, lock, and verbatim markers (2026-07-14)

A thread marker's color now carries *whose turn it is*, derived from `status`:
the agent's turn (an un-answered thread) is amber, the user's turn (the agent
has replied) is green. Type is read from the block, not the color. A sent,
un-answered edit seals its block with an amber border, and in-place editing is
disabled there — a note or comment still routes through its own path, so only
re-mutating the submitted suggestion is blocked (roll back to change). The
border is the whole lock signal; the "sent · awaiting agent" chip is gone.

Markers carry only authored content. Dropped as redundant with color and
position: the type glyph, the "awaiting agent" / "your turn" labels, the
"Agent:" author prefix, and quotes around a user comment. The viewer places and
colors authored text and synthesizes nothing: an un-answered edit shows no
marker line (the sealed block represents it), and replies render verbatim.

Enumeration follows: the agent is handed the un-answered set (`status` not
`answered`) each round rather than a since-baseline cursor. The turn clock stays
for viewer-side collapse and change-bar aging only.

Still to build: gating a sealed block against a disk refresh until its edit is
answered; the resolve transition (reply unseals, the block morphs to the agent's
text with the change highlight); turn-coloring the answered-edit collapsed line
and the expanded card; and the host-side un-answered enumeration.

## Freeze-source inversion (2026-07-14)

The source is now frozen: a user edit never mutates `sourceText`, and the marked
overlay is the single truth for both decoration and the `[Edit]` envelope. The
parallel diff machinery is gone — `workingSource`/`pendingBaseline`, the
line-diff hunks (`computePendingHunks`), the rendered→source splice
(`spliceRenderedEditIntoSource`, the source-corruption source), the captured
`editRendered` map, the track-changes ghost, and the whole-doc
`rerenderFromWorkingSource` all retired. `blockOverlays` is re-keyed by the
block's stable `data-md-anchor-id` (`{ html, note }`); decoration and the
envelope both enumerate it directly. Commit, undo, the refresh-freeze gate, the
send gate, and the pending count all key on `blockOverlays.size`.

The payoff the user asked for: **editing is limited to commenting-like**, so
markup blocks strike in place like prose — the raw-source `<textarea>` fallback
(and `canEditRendered`) is deleted; striking a word inside `**bold**` leaves a
`<del>` inside the rendered `<strong>`, and `overlayToEnvelope` ships
`<del>bold</del>` with no `**` (the agent maps rendered marks to source). Because
nothing splices into source, the earlier corruption (rendered-text-minus-markdown
written back) is impossible by construction. Verified: 74 jsdom checks, plus
real-app drives confirming markup strike-in-place with the in-memory source
intact, and the seal/turn/resolve lifecycle unchanged.

## Layout and persistence decisions (2026-07-14)

**Layout stays the two-page book-spread.** Both columns are the document (page
N | page N+1), advanced by whole page-flips. A "turn column" — the second column
holding pending edits / agent replies / activity instead of a second document
page — was weighed and declined: the current two-page read is better. Annotations
live inline, anchored to their blocks, not in a side rail.

**A block reads the same with or without an annotation.** Annotations rest
lightly — struck/inserted marks in place, a slim note line, a one-line collapsed
thread — and never restructure the page. The no-annotation and has-annotation
states should look the same or nearly so: a resting annotation is a small mark,
not a card that pushes the prose around (cards show only briefly for a fresh
reply, then collapse).

**Persistence is persist-on-send; there are no unsent drafts to lose.** The .md
is never written (an edit is a comment). Pending edits and comments live in
memory; the UX encourages sending rather than hoarding drafts — the primary
action on an edit's control (and ⌘↩) is Send, which flushes *all* pending edits
and comments to the sidecar store in one batch, and each send persists there. So
no separate crash-safe-draft mechanism is built: sending is the persistence, and
it is the default next step after an edit or comment. (Superseded 2026-12-13:
what is clicked away from is a draft in the store, as on a review; "Unsent
work is a draft in the store" below.)

## Edit instead: comment → edit switch (2026-08-30)

The dispatch's accepted cost bites a specific reflex: select, type, and the
hand meant to type over the selection, as in every editor. The letter opened a
comment card instead. Backing out and redoing it as ⌫-then-type is three
gestures for a one-gesture intent.

The recovery is one chord inside the composer: ⌘E (Ctrl+E off Mac) converts
the card to an edit. Whatever the card holds is the replacement — the block
editor opens with the selection struck and the card's text inserted after it,
exactly the marks the same keystrokes would have left had the first one been an
editing key. A block-click target inserts at the held click caret. An emptied
card converts too: the editor opens with the selection back live, ready to be
typed over. The card also carries the action as a button ("Edit instead ⌘E"),
its chord shown, since nothing else would teach it.

Only fresh cards convert. A revisited queued comment is a comment; it keeps
Discard as its only destructive exit. A block the editor refuses (sealed,
image-only) keeps the card and its text and toasts the same line the editor
would.

Mechanics: the target and its selection record stay armed across the card's
close, and `openBlockEditor` takes the card text as `entryText`, entering
through the same strike-then-insert path as a printable entry key. The live
DOM selection is gone by then (Chromium collapses it into the focused
textarea), so the switch works from the armed record's offsets — the same
fallback a virtual-drag selection uses.

## Reply composer exits (2026-09-03)

A reply composer has the comment bubble's three exits. Click-away collapses
it: the typed text rests inside the card as an amber draft row standing where
the Reply button was (empty text keeps nothing), and the click acts as usual;
clicking the row reopens the composer seeded with the draft. Escape retreats:
the session's typing is dropped and an earlier draft survives as its row.
Discard destroys draft and all; Send clears it. Drafts live in the viewer
session only, keyed by thread id, and die with the document.

The collapse rebuilds the card's foot in place in both copies rather than
re-rendering the thread layer, so the click that caused it still finds its
block in the DOM. Keys typed inside the composer stay its own (no flips, no
comment dispatch under a typing reply); keys landing anywhere else are the
page's, so an armed selection takes its letter. Before this, an open reply
swallowed every key page-wide and nothing closed it on click-away, which read
as "typing to comment does nothing". Rebuilds are frozen while a reply is
open, so a resize no longer rips the composer out from under the typist.

## Erasing a strike takes it back (2026-10-06)

Erasing your own change takes it back. Deleting an insertion already removed
it; erasing struck text now restores it, since a strike is your change too.
Before this the only ways back were ⌘Z, which steps back through every later
action, and Revert, which drops the whole block. Erasing restores one strike
in place, with the same key that made it.

A run of erases keeps the job its first erase found. Each ⌫/Delete that lands
where the caret was left continues the run. A striking run hops older
strikes, so erasing on through a sentence never brings back an earlier
strike. A taking-back run stops at the end of the marks while the key is
held; the next separate press strikes on. A selection takes back only when
it holds no original text; with any, it strikes as before. Neighbouring
strikes join into one `<del>`, so a word erased char by char reaches the
agent as one strike and a later run hops it in one press.

The click caret counts struck text (on-screen offsets, which the review
editor already used), so a click just past a strike holds the caret there,
even at a block's end, and the entry ⌫ reaches it. The rules live in
`eraseInBlock` (edit-marks.js), shared by both hosts.

## An edit shows when it lands (2026-10-12)

The agent replies, changes the document, then sets the status after its
sweep (agent-threads contract), so the status can trail the change by a
model step. A sent edit used to hold its marks, or the sent box over a block
whose text had moved, until `resolved`; the change sat on disk behind the
user's suggestion. Now a document written after the agent's first reply to
the user's last word is the edit applied (`editLandedIn`, by the document's
mtime against the reply's `ts`): the block shows the document and the thread
renders as an open card under it until the status folds it. The marks still
hold while they fit the block, which covers the reply arriving before the
write.

The refresh hold for sealed blocks is gone: only the agent writes the
document, and it replies before it writes. Each poll tick reads the thread
store, then the document, and draws them together, so a thread is never
pointed at text the page does not hold yet.

## Queued comments let the agent's writes through (2026-10-13)

Queued comments no longer hold the agent's writes. An open composer, a reply,
or edits still do, and a held write is marked on the bar and on the comment
that holds it. What the page does with the agent's writes while you work, the
trade-offs taken, and the road to updates while typing are in
[md-live-updates-design.md](md-live-updates-design.md).

## Click, caret and highlight (2026-11-25)

Each state now has one look, so the screen says what the next key does
(discussion record: `.git/discussion/md-click-modes.md`). Supersedes the hover
wash, the armed caret and its first-key edits ("Mode dispatch" and "Pending
actions"), and the mark-click strip, and renames "Edit instead".

- **Yellow marks what a comment is about.** No hover wash: reading paints
  nothing, so the click is what changes the page. A clicked block wears the
  comment yellow, paler than a selection's, a few words or a whole block
  alike (a grey wash first, too faint on the grey page; no edge bar, since
  left bars mean change and landing). A selection target shows only its own
  yellow. The open editor carries none.
- **Full yellow for the words being written about, faint for the queue**
  (2026-12-15). A queued comment's words wore the composer's yellow, so a
  draft and a queued comment in one block could not be told apart. Queued
  words are faint now; the mark under the pointer lifts its own words to
  the full yellow, which pairs marks with words when several rest under one
  block. The pairing runs from the mark only: reading paints nothing.
  Strength, not form: an underline is an edit's inserted text, and a hue or
  a number per comment would put a second meaning into the yellow. At 0.10
  the faint yellow vanished on a code block's grey; 0.16 holds on both.
- **A caret means typing edits there.** A clicked block holds no caret:
  clicking mid-word to edit is not a gesture anyone makes, so every
  character typed there opens a comment on the block, punctuation, digits
  and non-Latin letters included (Space and the arrows turn pages, ⌫ does
  nothing). The bar says `type to comment`. Over a selection the split
  stays: letters and digits comment, ⌫ strikes it, punctuation types over
  it. Editing, the native caret is amber (`caret-color`), the colour typed
  text takes, and the bar says `typing edits · Esc reverts`. (A first cut
  held a steady slate caret on the clicked block for ⌫ and punctuation to
  act at; with gaps, marks and selections as the ways into an edit, it only
  cluttered the comment state.)
- **What's under the pointer picks the state.** A word arms the block for a
  comment. A gap (one space between two non-space characters, in prose,
  outside the user's marks) opens the editor there; so does a click on the
  user's own strike or insertion, at the click point. A click is at the gap
  when the caret would land beside the space, the nearest letter boundary:
  on the space, or on the near half of the letter either side (about 12px a
  gap where the space alone is about 4px; a click past a line's end never
  counts). The end of a block is a gap too: a click on the near half of its
  last character opens the editor after it, the way to add a word at the
  end. The cost is that more clicks meant as comments open the editor;
  nothing moves, so that costs an Esc or To comment. A double-click in an untouched gap editor still selects the
  word for a comment (the review's too, since 2026-12-09). Over a gap the
  pointer is an amber I-beam. A sealed block's gap arms it for a comment.
  While an edit is open, every click in its block (either copy; in a table,
  its cell) goes on with it, a click on a word resting the caret after the
  word, and the pointer is amber over all of it; a click on a word anywhere
  else ends the edit and arms that block, under the plain pointer (user,
  2026-12-12: with amber over gaps alone, the same pointer over a word meant
  "move the caret" inside the edit and "comment" outside it, split by a
  line nothing drew, so a second click left the edit only sometimes). One
  rule then reads off the pointer: amber, the click edits; plain, it
  comments (`editsOnAt`, and `refreshGapHover` for an edit that opens or
  ends under a still pointer).
  (A first cut took only clicks whose whole pixel column lay inside the
  space, against a slot that shifted the line; once nothing moved, that
  precision only made gaps hard to hit.)
  A plain click on a selection lets go of it and is then a click like any
  other: on a word it arms the block (2026-12-09). Only the click that made
  the selection, the last of a double or triple click or a Shift-click,
  arms the selection itself. Until then every click on a selection armed it
  again, since the browser drops the selection only after the click, and
  Esc cleared the armed selection but left the browser's own behind,
  unseen, for the next click to arm. Nothing but a click on other text let
  go of a sentence a triple click had selected. The review already let go
  of it, as a browser does; now it also arms the block, and Esc there
  also lets go of a selection in the commit message, which had a hidden
  armed block of its own that Esc took first.
- **A gap gets a block caret.** The native caret waits just before the space,
  drawn as an amber block (`caret-shape: block`) that covers exactly the space:
  the terminal's cursor on the cell where the next character goes. Nothing is
  inserted and nothing moves. The first input or any caret move returns the
  bar. At a block's end there is no character to cover and Chromium draws
  the block a digit wide, twice a space, so there the native caret hides
  and the block's `::after` draws one a space wide in the block's own font,
  as tall as the text, blinking while the block has focus (`markGapCaret`). Text typed there enters with a space before it (`foo baz bar`);
  closing punctuation joins the word before (`foo, bar`); ⌫ erases into the
  word before, Delete strikes the space. Enter at a fresh gap caret breaks
  the line rather than sending. Commit drops a typed trailing space against
  the gap's own. A first build opened a slot instead (an empty box one letter
  wide with a space each side); it moved the rest of the line on the click,
  and the first key shows the same shape anyway.
- **Clicking your own marks reopens the edit** with its strip, which replaces
  the separate expanded strip (`expandedHunkKey`, `buildStripHolder` and its
  scroll-into-view `ensureVisibleInPane` are gone; the live strip pins itself
  to the page edge instead). The resting note row opens the same editor with
  the note focused, and steps aside while it is open. The strip's Revert now drops the block's
  whole edit, a reopened earlier one included; Esc still backs out of the
  session only.
- **To edit / To comment.** "Edit instead" is now "To edit", named for where
  the words go like To prompt beside it, and offered on a comment over a
  selection only: select-and-type is the reflex that means "replace this",
  and a whole-block comment has no spot to edit at. The edit strip carries
  the mirror, "To comment" (both on ⌘E): it takes the typed text out of the
  page into a comment on the block, or on the selection the editor struck at
  entry. It shows only while the edit is one a comment could have made (one
  insertion, over at most the opening selection, on a block with no earlier
  edit, empty note), so over a selection the two undo each other. A
  `Comment | Edit` switch was mocked and dropped: it made the user read both
  labels to learn what the page already shows.
- **A selection takes whole words** (`src/word-snap.js`). An edit is an
  intent and a comment quotes words, so part of a word, or the space beside
  one, is never what is meant: an end inside a word grows to the word's edge
  (Unicode word segmentation, CJK included) and spaces at either end fall
  away. The drag record snaps live, so the highlight shows what will be
  quoted or replaced; a double- or triple-click selection snaps too, and the
  live selection is replaced by the snapped one so ⌫ and the quote agree.
  Code and terminal output snap too (user, 2026-11-28: copying part of a
  word is a minor need, and one rule everywhere is easier to learn; before,
  code blocks, review code and terminal output kept exact ends for copying),
  but keep the spaces at a selection's ends, since a line's indentation is
  part of what a copy pastes (`trim: false`). The cost: no selecting part
  of a token Unicode keeps whole (`42ms`, a hash, `obj.method`). In the
  terminal a drag snaps on mouseup within each end's logical line
  (`terminal-word-snap.js`, mapping xterm's cells, a wide character two, to
  text); a double- or triple-click keeps xterm's own word (a whole path or
  URL) and line.
- **The page's words go whole; your own text is ordinary text**
  (`edit-marks.js` `eraseTarget` / `eraseAtCaret` / `moveByWord` /
  `settleCaretAfterWord`). The text that was on the page is made of whole
  units, its words and its punctuation marks: you strike or restore a unit
  and insert between units, never edit inside one (part of a page word is
  never what an intent means, so there is no partial-word editing to
  support). The text you typed is ordinary text, a letter at a time. History: from 2026-11-25 everything worked a
  word at a time (user: the agent reads intent and handles typos, so the
  unit of re-work is the word), your own typing and the comment box
  included, ⌫ taking a whole typed word; on 2026-11-28 the user found that
  too hard to learn and not worth it, and the word unit stayed only on the
  page's text, where it is what a strike shows.
  A word is what Unicode word segmentation finds, as a selection snaps to,
  and each run of punctuation between words is a unit of its own
  (`word-snap.js` `pageUnits`; user, 2026-11-28): `the timer, then
  (maybe) waits.` is `the`, `timer`, `,`, `then`, `(`, `maybe`, `)`,
  `waits`, `.`; `don't`, `3.14` and `node.js` stay whole. So ⌫ after a
  full stop strikes the stop, the next ⌫ the word (one strike, the two
  adjoining), a comma goes on its own from where you would click, a click
  on `waits` rests at `waits|.`, and typing there gives `waits forever.`.
  It costs a press per punctuation mark when striking on through a
  sentence, few in practice. How it got here: before 2026-11-27 a word was
  a run between spaces, so ⌫ took a whole `book/books`, `well-known` or
  URL; then Unicode words with the punctuation riding along (`book/`,
  `books`; user: `book/books` is two words), which left no way to put a
  word before a full stop, patched for a day by a caret stop between a
  word and the punctuation after it; then punctuation as its own unit,
  which makes that stop an ordinary unit end and each thing on screen one
  unit. Undo steps and a new word's spacing still count words with their
  punctuation (`wordSpans`), so typing `book/` is one step.
  ⌫/Delete (and Option/Ctrl+⌫) on a page unit strike it, or bring a struck
  unit back, whole. Backward, the spaces between the unit and the caret go
  too, so striking on through a sentence makes one strike, unless taking
  them would join the text either side (Delete at `the |(maybe)` leaves
  `the maybe)`; `wordEraseSpan`). Your own text goes as the browser's span
  says (a letter; with Option a word), kept to your text; your typed part
  of a word goes first, and taking back your last letter at a gap takes
  the gap's opening space with it. Since a space is struck only with a
  word, a take-back also brings back a strike left holding only spaces
  beside it, and two strikes with only spaces between join into one, the
  spaces struck (both words gone, the space between goes; strike "the
  file", take back each word: no struck space remains), and an insertion
  left holding only spaces goes (the space a typed word came with); such
  marks elsewhere stay. The press-run rule stands (striking runs hop older
  strikes, a held take-back stops at the page's text), tracked by
  on-screen caret offset since the gap caret re-seats the caret. A held key
  strikes or restores a page unit every 150 ms instead of one per key
  repeat; your letters go at key-repeat speed. Across the page's text ←/→
  move to the next unit end, Shift grows a selection by words, and ↑/↓ and
  a click inside the open edit settle after the page unit they land in. Through your own text the browser moves the caret a
  letter (`yoursBeside`), and a click in it lands where it is.
- **One caret at rest: the block means a new word** (user, 2026-11-25: a
  caret left at a word's start glued typing onto the word, and two caret
  kinds asked the reader to know which adds spaces). Wherever the caret
  rests between the page's words (after a click, an arrow, ⌫, an undo, at
  the block's start or end) it is the block (`isBetweenWords`). Touching
  your own text it is the bar, and typing goes on with your text. The
  shape is the whole signal: the block says a new word goes here, the bar
  says your text continues here. A caret
  that lands at a word's start after a space rests on that space instead
  (`restingOffset`: the block covers a space, never a letter it seems to
  replace; a struck space, a line break, the block's start and an opening
  bracket keep it on the letter; between a word and the punctuation after
  it, it covers the punctuation), and the word erase records that spot so
  a run goes on. A bar before punctuation (`waits|.`) was weighed and
  dropped (2026-11-28):
  it would not hide the stop, but typing there still makes a new word with
  its space, so the shape would stop saying which caret adds spaces; the
  stop under the block is never replaced. The first text typed at a
  resting caret is a new word (`insertAtGap`): a space
  before it after a word, a space after it before a word (a letter or
  digit, or an opening bracket or quote leading into one), the caret kept
  inside before any space added after. Between two words with no space
  between them (`book/|books`) it goes in as typed: you type what joins
  them (`pages/`), since spaces there would break up the run. Typing over
  a selection, To edit and paste over a selection do the same after the
  strike (`~~utilizes~~ uses`). Enter breaks the line only at a gap
  nothing has been done at yet; elsewhere it sends. Before any input the
  block flag is checked against the live caret, so a caret moved without a
  selectionchange never pads. Commit collapses spaces typed before an
  added one. A selection made inside the open edit snaps to the page's
  whole words (an end in your own text stays where it is) and stays the
  edit's own (the mouseup no longer arms it as a comment selection).
  Selection ⌫ and the line deletes (⌘⌫) keep the browser's span.
- **The comment box is a plain text box** (user, 2026-11-28). From
  2026-11-25 it typed a word at a time like the edit (⌫ took a word, the
  arrows moved by words, a resting caret was the block and spaced a new
  word, a selection snapped to words); that went with the word unit on
  your own text: what you type in it is yours, and a text box's habits are
  what fingers expect. Only its undo history is its own (below).
- **Undo and redo stay within the current edit or comment** (2026-11-26).
  ⌘Z / ⇧⌘Z (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y elsewhere) step through it, all
  the way back to where it opened and forward to its last change, and stop
  there. A typed word is one step (2026-11-27), and so is a word of your
  own text erased (2026-11-28): a key typed, or a ⌫ pressed, where the last
  one left the caret (`typedTo`, `erasedTo`) joins the step unless it starts
  or reaches another word (`startsNewWord` in `word-snap.js`, by `wordSpans`
  over the text typed or erased in the step so far, so spaces typed ahead
  of a word ride with it and `book/books` is two steps). An IME
  composition is a step of its own; in a script written without spaces it
  is the word. A page word struck or restored, a paste and a strike over a
  selection are a step each, and the key that opened the edit starts its
  first word. Held, ⌘Z steps every `HOLD_WORD_MS`. The word, over the
  typing run (a key typed where the last one left the caret, as in a text
  box): a run's size rests on history the screen never shows (whether you
  clicked mid-sentence), so one ⌘Z could take a whole comment, while a
  word is a unit you can see. Esc and Discard are the all-at-once exit.
  The edits keep their own snapshot stacks (`pushEditingUndo` /
  `joinUndoStep`; the review's `pushUndo`). The comment box keeps its own
  too (`comment-undo.js`). Undo goes back to how the box opened, and what you
  opened it with counts as yours (`seedFrom`, 2026-11-27): the key that
  opened it starts your first word (undo of "keep" goes straight to empty,
  never to a lone "k"), and a paste that opened it is a step of its own;
  text the box was handed (To comment's words, a reopened queued comment, a
  saved draft) is where undo stops. The page's native undo history cannot
  serve: it is shared by every field in the document, the terminal's hidden input included, so an undo
  past the box's first change reached into the terminal's field (and with
  no Edit menu macOS gave the box no redo). Undo and redo write the value
  directly, outside that native history; the context menu's Undo/Redo
  arrive as `historyUndo`/`historyRedo` and step the same history.
  Text typed right against your own insertion joins it, so the agent reads
  one insertion.
- The review's commit message follows the same rules
  (`review-comments-design.md`, 2026-11-25), and since 2026-12-09 so does
  the rest of the review, with nothing to edit: a click arms a block of
  its prose or a line of its code ("A review's clicks are a document's").
  Since 2026-12-12 a markdown file's card edits as the commit message does
  ("A markdown file's card is edited as a document is").

## Pages are sheets; repeated lines are shaded (2026-11-29)

In the split view the spread did not read as two pages. The terminal below it
runs the full width undivided, so the band above read as one wide panel with a
hole in the middle; at full size the spread is the whole window and the gutter
reads as a gutter. Each page is now a sheet (a lighter surface with a hairline
edge, the band showing between the two), the convention every two-page viewer
uses, so left-then-right needs no mark of its own. Same look at both sizes.

The repeat brackets became a shade: a page that opens with repeated lines is
shaded from its sheet's top edge down to where fresh text begins, on both seams
(facing page and page turn). The shade means "already read" and nothing else:

- Never on unread text. A matched pair (the left page's last lines shaded too,
  as the original of the right page's repeat) linked the pages explicitly, but
  it shaded lines the reader had not reached, which reads as skippable just as
  they arrive. Recognising the words read a second ago does the linking.
- Full sheet width, attached to the sheet's edge. A text-width grey box reads
  as a code block; a floating band varies in the paper around it; feathered
  ends add a third shape. Edge-attached zones have only sheet edges and line
  boundaries. Its bottom edge sits where the two line boxes meet, mid-gap.
- Both tops shaded at once read as a row across the spread, and that reading
  is now true (both are "already read", each on its own sheet). It was
  confusing only while a band also meant "this continues there".

Declined on the way: a centre divider (a hairline in the gutter, then one with
end caps tracking the seams: a single line cannot agree with two pages'
different repeat depths), and a connector from the left page's last line up
the gutter into the right page's fresh start (clear, but line-work to trace).

**The bar counts spreads.** "4 / 33" sits in the bar beside the copy button:
the current spread and the spreads the document takes. The spread is the unit
because a turn moves one; numbering pages would step by two for a unit nobody
moves by alone, and a folio on one sheet reads as that page's number. It is
bar chrome, not page ink, so one count serves both pages and the sheets stay
quiet. It is computed by the turn's own arithmetic (turns back to the start,
plus one; plus the turns ahead), so it always says what turning does. The
total is per page size, as in any reflowing reader: golden holds less per page
than full, and the reading position survives the switch, so both numbers
change. A percentage would stay put across sizes but stop saying how many
turns are left. Hidden when the document fits one spread.

**A wheel notch turns one spread.** Wheel travel used to add up to 40px for a
turn, reset by any pause over 250ms (for macOS momentum). A slow notch on macOS
is 4px, so a slowly rolled wheel never turned at all. A notch is now told from
a trackpad stream by quiet: an event alone by 50ms on both sides turns one
spread (Windows notches, 100px or a page, turn at once by travel). Trackpad
pushes and their momentum keep the travel rule. The rules and their device
numbers are in `wheel-turns.js`; `test/wheel-turns.test.js` replays each
device's pattern.

## A long thread folds, and reads whole (2026-12-03)

**Every card folds on click.** A card that stands on its own, because the
thread needs the user or the agent's explanation waits on its status, had no
fold: folding would hide the one thing that needs the user. An agent reply
longer than the page made that card something the reader could not put aside.
It now folds as a waiting or resolved card does, on a click anywhere on it,
and only by hand. Its row keeps the amber edge and takes no working pulse (an
explanation folds to the plain waiting row), and the agent's next reply or
status opens the card again (`threadAgentWord`). Folded from a later page of
the card, the spread turns to the row. The cost is the one the other cards
already pay: the first click of a double-click folds the card, so text in it
is selected by drag.

**A card taller than a page starts under its block.** The bottom trim ended a
page above any card its edge cut, which is right for a card the seating pass
moves whole onto the next page. A card taller than a page is seated nowhere,
so everything of it from that cut down to the next page's top was on no page.
The trim now leaves such a card to split on its lines (`maxKeepBoxHeight`,
shared with the seating). `test/e2e/md-fold-tall-card.mjs` covers both.

## A click on punctuation, and just after the end (2026-12-05)

Discussion record: `.git/discussion/md-table-cells-and-punctuation.md`.
Extends "What's under the pointer picks the state" above; the hit-tests are
`gapCharAtPoint` and `blockEndAtPoint` in `edit-marks.js`, shared with the
review's commit message.

**Punctuation after a word is a gap.** Inside an open edit the caret could
already rest between a word and its full stop, and a word typed there came
out as `waits forever.`, but nothing on the page opened the edit there: the
stop's left half armed the block and its right half was the near half of the
space after it. A click on a punctuation run that follows a word, or on the
near half of that word's last letter, now opens the editor between the two,
the block caret on the punctuation. The whole run means "before it". A full
stop is about 4px wide, so its halves cannot mean two places, and the rule a
reader can hold is: click the mark to write before it, the space to write
after it. The cost is that a stop's right half no longer reaches the spot
after it; the space and the near half of the next word still do. Left alone:
punctuation with a word joined on after it (`book/books`, `well-known`, a
URL), where the click is on one run; an opening bracket or quote, which
belongs with what follows; and code, inline or block, where punctuation is
syntax (a stop after a code span is prose and counts). A typed trailing space
is dropped before punctuation when the edit rests (`waits forever .`), as it
already was against a gap's own space.

**The spot just after a block's last character is its end.** The end was
reached only by the near half of the last character, which for a final full
stop is 2px, and with the whole stop now meaning "before it" there would have
been no click for adding a sentence at the end. The spot where the end caret
is drawn counts: from the last character's right edge for half its box's
height (about a letter, the font setting both), and the caret may land past
white space that trails the text. The rest of a blank line still arms the
block for a comment.

**A block's start is a gap as well** (2026-12-29). The arrows could rest the
caret before a block's first word and a word typed there got its space, but no
click reached it and the pointer stayed plain, so adding a word at the
beginning of a paragraph took a click after its first word and a ←. The near
half of the first character is the start, and so is the spot just before it, as
wide as the end's (`blockStartAtPoint`); a table's cells each have one. That
spot is outside the block's box, in the page's margin or a list's gutter, so
the block is found from the point rather than from the element under it
(`blockAtPoint`), and never over another block's text. Chromium's hit-test
finds no text of an editable block from outside it, so a page also names the
block of its open edit: a press at that block's start goes on with the edit.
Only a single click counts there: a double click in the margin still asks for
the column, or a review's three columns.

`test/click-gap.test.js` lays a block out on a mocked line and clicks each
half of each character; `test/e2e/md-click-insert.mjs` clicks real boxes.

## A table's cell is what a click points at (2026-12-05)

Discussion record: `.git/discussion/md-table-cells-and-punctuation.md`.

A table is one block (`table_open` takes the anchor; rows and cells take
none), so every click in it took the whole table. A word clicked anywhere
armed all of it and the comment quoted all of it. Only the table's last cell
had an end to add a word at, and its caret, the block's `::after`, was laid
out as a row under the table. An empty cell could not be entered. And a
click on the start of a cell's first word opened an edit in the cell before:
the table's text holds the line break markdown-it writes after each cell,
which the gap test read as one space between two words.

**The cell is the unit a click takes; the table stays the unit of an edit.**
(The second half was undone the same day: "An edit in a table is its
cell's", below, which also stops the arrows at the cell's edge.)

- **A comment is about the clicked cell.** A click on a cell's word, or on
  the blank part of a cell that has text, arms that cell: its box wears the
  block's wash and the comment's card sits under the table. The armed cell
  is recorded as a selection of exactly its text, marked as a cell
  (`cellSelectionRecord`), so everything a selection's comment does holds
  for it: the quote, its seat across a refresh, the highlight while it waits
  in the queue, To edit. Its keys are a block's (every character comments,
  Space and the arrows turn pages, ⌫ does nothing) and a page turn leaves it
  armed, so a stray click in a table costs what one in a paragraph does. To
  edit is offered because a cell holds a value, and typing a new one over it
  is the habit a table teaches: the text replaces the cell's.
- **The quote says where it is.** A cell's text ("Yes", "0") repeats down a
  table and along a row, so the anchor of any quote from inside one row
  carries the row's text as `context`, whatever the quote's length, and a
  quote inside one cell carries its column's header as `column`
  (`tableContextFor`; `contract.md` allows a surface its own anchor fields,
  and `threads.py` prints this one). An open card's readback looks
  for the quote in that row and column (`tableAnchorScope`). Words selected
  in a cell get the same context, where they had the whole table's text.
- **Every cell has a start and an end, and an empty cell is all end.** The gap tests
  read the clicked cell's text alone (`cellOf` in `edit-marks.js`), so a gap
  never runs from one cell into the next and the start and end spots are each cell's. An
  empty cell has no last character to click after, so a click anywhere in it
  opens the caret there (`emptyCellAtPoint`); a cell holding only words you
  typed counts as empty, since nothing of the page's is there to comment on.
- **The end caret is drawn in the cell.** A table lays any content of its
  own out as a row, so there the `::after` is placed over the cell's end at
  a spot `markGapCaret` measures (`.md-gap-caret-cell`; the offsets live on
  the table element, outside the content the marks serialize).
- **Erasing stops at the cell's edge.** ⌫ in an empty cell would otherwise
  strike the last word of the cell before it (`eraseTarget`). The arrows
  still cross from cell to cell, as in any document editor, and Tab still
  goes to the edit's note.
- **Sent marks keep their place.** A sent edit's marks were put back by
  offsets counted with white space collapsed, and an empty cell is nothing
  but its place among the table's line breaks: words typed into one came
  back in the next cell that had text. Where the block still reads exactly
  as it was sent, an offset is now taken as it stands
  (`decorateMergedIntoBlock`); the elastic match remains for a block whose
  white space has changed.

**Why the edit stays the table's** (superseded below; kept for what was
weighed). Two deeper designs were weighed. With
each cell its own edit, every pending edit rests with its own row and every
sent one waits with its own, and nothing can sit under a cell: five changed
cells would stack five rows under the table with nothing tying each to its
cell, and fixing three values would be three edits, each with its own undo.
With cards and strips inside the table, under their row, the table is pulled
apart for as long as anything is pending or waiting, and a table is read down
its columns. What the choice costs: the whole table is sealed while one sent
edit waits, the agent is sent the whole table's text to find one changed
cell, and while an edit is open a click on another cell's word moves the
caret there (to comment on that cell, the edit is left first). Copy still
takes the table when a cell is armed: the table is what goes elsewhere, and
one cell's text is a selection away.

`test/click-gap.test.js` clicks a mocked row, `test/markdown-table-cells.test.js`
drives the viewer, `test/markdown-table-edit.test.js` covers the sent marks
and the readback, and `test/e2e/md-table-cells.mjs` runs it in the app.

## A sent edit's row shows what changed (2026-12-05)

Amends "Resting annotation row" above. An edit with no note has no prose of
the user's to lead its row, so the agent's reply carries the line; until that
reply came, the row fell back to the thread's first message as text: `[Edit]`
and the passage from its first word, tags and all. For a table that is its
first cells whichever cell was edited, so the row never reached the change.
It now shows the words the edit changed, struck and added, with up to three
words of their own line on each side (`buildEnvelopeChangeNode` in
`edit-marks.js`). A table's text is a cell to a line, so a changed cell
shows alone, and changes on different lines are set apart by a dot. A body
with no marks, or one with a conflict lead, still shows as text.

## A table alone is commented and edited there (2026-12-05)

The view of a table alone used to show a copy of the table, to read only. It now shows the
page's own table (`src/full-view.js`): the viewer's scroll element
takes the screen, and a stylesheet keyed to the table's anchor id hides
everything in the left page's article but the table, the blocks it is nested
in, and what rests under it. So the comment and edit code runs on the same
elements and the same state in both views, and nothing has to be carried
between them: what is queued or pending in one is there in the other.

**Crossing settles what is open**, as a click elsewhere does, in both
directions (`settleForViewChange`): a typed comment rests as its queued row,
a reply as its draft, an edit as its marks. Going in, the right page's copy
is not shown and a composer may be sitting in it; coming out, the element
leaves the document for a moment (below) and a field in it loses the
keyboard. The cell armed in the table is the cell armed on the page after.

**The cell is the unit, so a comment is a spreadsheet's.** On the page a
composer sits under its block; here the block is the whole screen. The first
design docked the composer at the bottom edge. Excel, Google Sheets and
Numbers agree on another, which is what a reader of a table already knows:

- the box opens beside the cell, level with its top: on the right where the
  screen has room, on the left where it has not, so the cell's own column
  (where the next cell to comment on usually is) stays clear; under or over
  the row only where neither side has room (`seatCardInTableFocus`). It is
  laid in the table's scrolling content and goes where its cell goes. The
  side is chosen once, as it opens.
- a cell a comment waits on wears a mark in its corner and says the comment
  to a resting pointer; a click on it opens that comment again
  (`syncWaitingCellMarks`, `waitingCommentAt`). The comment's row is still
  under the table's last row, as on the page, which may be screens away.
- the bar counts what a Send would take and steps through the queued
  comments (a sheet's next and previous), beside a Send.

From the terminal's comment bubble it takes the grip: what the box covers
cannot be scrolled out from under it. An edit is typed in the cell itself;
its note is the one thing docked to the bottom edge, as a sheet's formula
bar is docked while a cell is edited in place, and because a box at the
caret would sit on the next cell to edit. The page's own tables keep the
page's model: there a comment's row is under its block.

Not done, and the open design question: a sent thread and the agent's reply
still rest in rows under the table. A sheet would show them at the cell.

**A queued selection keeps its place in the source's text.** Every offset
counts the block's text as drawn: inserted words in, struck ones out. An
edit made after a comment was queued, earlier in the same block, moved that
text under the comment's words, and its highlight slid off them. In a table
that is every edit, since the table is one block. A queued selection now
also keeps its span in the text as the frozen source renders it, which no
edit moves (`textReadings`, `noteQueuedSelectionSource`), and every render
puts it back on the page from there.

**The window's animation.** macOS animates a window into and out of full
screen, and Chromium can be asked for one of the two at a time. Told to
leave while the window is still animating in, Electron lets the window go
back but reports the tab as still full screen for the length of the
transition, so the page is never told it left; its next request is then
granted by the page alone, in a window that is not full screen, and ends at
whatever next makes the two compare notes (a resize, a screenshot). So the
view asks for nothing while the window it moved is still moving: main sends
the end of each animation (`window-full-screen`), a close the user asks for
inside the entry happens when it has arrived, and an entry asked for inside
the exit is made when the window is back (`createFullView`). The image
viewer has the same exposure and no such gate.

Everything outside a full-screen element is inert, so the keyboard rests on
the scroll element while the view is up (`focusViewer`), and the window's
toasts, drawn under it, are shown inside it. Esc is locked to the page
(`navigator.keyboard.lock`), so it backs out of a comment or an edit before
it closes the table.

`test/markdown-table-fullscreen.test.js` drives the two views, the marks,
the count and the selection's place in jsdom;
`test/e2e/md-table-fullscreen.mjs` runs it in the app, where the box sits,
the refresh under it, and the window's animation.

## An edit in a table is its cell's (2026-12-05)

Amends the two sections above. With a click taking one cell and a comment
being about one cell, an edit that stayed the table's read as a fault: words
typed into three cells were one edit with one note, so a note written about
one cell was sent as the note for all three, and Revert took back every
cell. A cell is to a table what a paragraph is to the page, and an edit is
now the cell's, as a comment is.

- **One pending edit to a cell.** `state.blockOverlays` is keyed by the
  block and, in a table, the cell (`editKey`); a cell's overlay holds that
  cell's marked content and its own note. The table is still the element
  that takes the keyboard, since the marks, the mirror on the other page and
  the gap carets are all the block's, and a commit reads every marked cell
  back into its own overlay (`commitTableCells`).
- **An open edit stays in its cell.** The caret is put back at the edge an
  arrow carried it over (`keepCaretInCell`), which amends "the arrows still
  cross from cell to cell" above. A press on another cell ends the edit, as
  a press on another paragraph does, and is then that cell's own press: an
  edit at its end, its own change, or the cell armed for a comment
  (`carryPressPastEdit`).
- **The note says which cell it is about.** The strip is captioned with the
  cell's column and its row's first cell (`cellLabel`), and each edited cell
  rests as a row of its own under the table, captioned the same, in the
  table's order; the row opens that cell's edit again. Revert drops that
  cell's edit alone. In the table's own view, a cell whose edit has a note wears the
  corner mark a queued comment's cell does, and the bar counts cells.
- **Sent, each cell is a thread.** Its envelope is the cell with its marks
  and its anchor is the one a quote from that cell has: the cell's text, its
  row as `context`, its column's header as `column` (an empty cell has no
  text to quote, so its row stands in and the column tells which cell of
  it). The agent no longer has to find one changed cell in the table's text.
  Nothing in `contract.md` changes; these are the fields a cell's comment
  already sends.
- **The seal is the cell's.** The marks come back in their cell
  (`decorateSentCell`, by the row and column, read as the source has them so
  that two sent edits in one row each find their own) and that cell alone is
  sealed while its thread waits, so the rest of the table stays open. Its
  waiting row keeps the cell's name (`nameRowCell`). A thread sent before
  this, the whole table in one envelope, has no row in its anchor and is
  drawn and sealed as it was.
- **One corner mark, in two colours.** A cell with something of the user's
  waiting on it wears a sheet's mark in its corner, on the page and full
  screen alike: yellowish while that is still queued (a comment on the cell,
  or an edit of it, noted or not), gray once it is sent
  (`syncWaitingCellMarks`, `markSentCell`). It says the comment or the
  edit's note to a resting pointer. So a Send changes a cell's colour and
  nothing else, and the marks on a table are the count the bar shows. The
  sealed cell was first drawn as a gray box round the cell, the block's seal
  made small; beside the queued mark that read as a different kind of thing,
  and a box on every sent cell was heavy in a table. The gray mark is now
  all of the seal that shows. This amends "the page's own tables keep the
  page's model" above as far as the marks go: the rows and the composers
  are still the page's there, and a click on a marked cell opens its queued
  comment only in the table's own view, where its row is out of reach.

What the objections above came to. Rows stacked under a table with nothing
tying each to its cell: each row names its cell and a click on it goes
there. Three values fixed being three edits, each with its own undo: that is
what three paragraphs are, and one Send still takes all of them. What this
costs: a selection dragged across cells and typed over leaves marks in each
of them, which become an edit each, the note going to the cell the selection
began in.

The note is not moved to the cell in the table's own view. A comment's box sits beside
its cell because nothing else is being done there; an edit is typed in the
cell, and a box at the caret would cover the cells a reader is comparing
with. The docked strip names its cell instead.

`test/markdown-table-cells.test.js` covers the open edit, the notes, the
rows and what is sent; `test/markdown-table-edit.test.js` the sent cells'
marks and seals beside the older whole-table threads; the three table
end-to-end tests run it in the app.

## A cell's notes open under its row (2026-12-06)

Amends the two sections above: the box beside the cell, the rows under the
table, and "the page's own tables keep the page's model".

A table is one block, and what is said about a block rests after it. In a
table that is after its last row. With the cell as the unit that put every
queued comment, edit note, waiting thread and agent's reply in one list
below the table, screens or pages from the cells they were about, and the
open question the section on a table alone left ("a sheet would show them at the
cell") was the whole problem once a table had more than a screenful of rows.
Three arrangements were weighed:

- **The list under the table, each row set in its cell's column.** Ties a
  row to its column and nothing to its row; in a long table the list is
  still out of sight.
- **A sheet's floating box at the cell**, for threads as for the composer.
  It covers the neighbouring cells, so it needs a grip to pull it aside,
  only one can usefully be open, and a question the agent has asked back
  cannot stand open over the table without hiding it.
- **The row opens up.** The row under the cell parts from the next one and
  the cell's notes lie in the gap, from the cell's column. Nothing is
  covered, several cells can be open at once, and a standing card costs
  only the rows it pushes down. This is what is built, on the page and full
  screen alike.

**At rest a cell's corner mark is all that shows**, in the two colours it
already had, read as whose move it is: yellowish for the user's (an unsent
comment or edit, and now a thread the agent has asked back on,
`md-cell-asks`), gray for the agent's. A resolved thread leaves no mark; its
folded history is the one thing of a cell's that still rests under the
table, with whatever is about the whole table.

**Open, the notes lie under the cell's row** (`syncCellGaps`). A cell is
open while it was opened by hand (`state.cellGaps`: a click on a marked
cell, closed by the gap's own close), while a card on it stands by itself
(the agent asked back, or is explaining: the same rule that stands a card
under a block), and while its composer or a reply on it is being typed. A
click on a cell whose only note is a queued comment opens that comment for
typing; one sent thread alone opens as its card; several notes stack, one
line each. The clicked cell is armed as any clicked cell is. A quote whose
anchor names no column (a header cell's, one that runs across cells) goes
with the cell it begins in, queued and sent alike (`waitingCellOf`,
`threadCellIn`).

**The box runs from the cell's left edge rightward**, so its first word is
under the cell's first; where the table ends too soon for a width that
reads well it runs leftward from the cell's right edge; where neither side
has that width it takes the side with more (`cellGapSpan`). One edge of it
is always an edge of the cell's column, and a notch on that side points at
the cell. Centred on the cell was the third candidate: it has no edge in
common with the column, so in a table of narrow columns it reads as being
under the neighbours.

**The notes are not put in the table.** A row of the table's own would put
their words into the table's text, which every offset, every quote and the
edit code count. They stay where every hand puts them, siblings after the
block, each stamped with its cell (`data-md-cell`), and the pass either
hides one (`md-gap-shut`) or lays it over the gap (`md-in-gap`, absolutely
placed): the row's cells are padded by the notes' height
(`tr.md-row-gap`, `--md-row-gap`), a band covers the padding from edge to
edge, and the notch and the close are laid with it
(`.md-cell-gap-layer`). A gap can bring a scrollbar in or take one out, so
the columns are measured again after the gaps are set. An observer lays
them again when a note or the table changes size.

**In the table's own view** the bar counts what is the user's to act on (the threads
that need an answer, then what a Send would take, with Send shown only for
the latter) and steps through the yellowish cells in the table's order. Esc
closes the cells opened by hand before it closes the table. A row clicked
while a gap above it closes stays under the pointer. A comment on the whole
table, which has no row, still floats with its grip.

**On the page** the same pass runs on both copies of every table, which
must lay out alike because the right page is the other copy a page further
on:

- every open cell is open in both, and the open composer's blank in the
  other copy is stamped with the same cell and lies in the same gap;
- the left page's article is made the notes' containing block
  (`position: relative`; the right page's already is, by its transform), so
  they scroll and clip with the page. That makes it its blocks'
  `offsetParent`, and `contentOffsetTop` keeps their offsets counting from
  the pane as before;
- a card in a gap is kept whole on a page as a card under a block is. A
  spacer in the flow would stand under the table, so the room goes inside
  the gap, above the card: the seating pass records it under the card's key
  where a spacer's height is recorded, and the gap pass reads it
  (`cellGapLead`). Cards are seated in the order they are seen on the page,
  which for a cell's is not the document's;
- a cell opened by hand, like a composer, is fitted onto its page by the
  least scroll (`revealCellNotes`); a card that stands by itself is never
  scrolled to, as under a block;
- every relayout that holds the page's top to its content lays the gaps
  before it measures (`preserveSpreadTopAcross`).

On the page Esc is left as it was (it disarms, then rolls the band up): a
cell opened by hand is reading state there, like a card opened under a
paragraph, and is closed by its own close.

What this costs. A card led onto the next page leaves its row's gap blank
to the page's foot. A comment across several cells is shown at the first
only. The cells opened by hand are kept by the table's block id, so a refresh that
renumbers the block shuts them; a card that stands by itself opens again on
its own.

`test/markdown-table-fullscreen.test.js` covers the rules in both views
(what is shut, what opens, what the count steps through, both copies
alike); `test/e2e/md-table-fullscreen.mjs` where a note lies full screen;
`test/e2e/md-table-page-notes.mjs` the page: the gap in both copies, the
composer at a page's foot, a card led onto the next page, a reply typed in
it.

## In a table a change is its cells' (2026-12-06)

The agent's change pulses the block it changed and leaves a bar in its
margin, and a jump to a line tints the block it lands on. A table is one
block, so each of these was the whole table's: one cell changed on row 40
and three pages of table pulsed green, the bar ran down all of them, and the
page turned to was the table's first. With the cell as the unit of a comment
and an edit, it is the unit of a change too.

- **A changed cell** is outlined, as a sheet outlines one, and is what
  pulses: it fills green inside its outline. Hovering it lights the words
  that changed in it.
- **Cells that changed side by side share one outline.** A cell draws an
  edge only where the cell beyond it did not change, so a new row is one box
  and a new column, header and all, is one box.
- **A row that went** leaves a line along the seam, under the row above it,
  which swells to a band as its pulse. The line is blue: the viewer's colour
  for where something was deleted (the words beside a cut, lit on hover, and
  the flash of a jump to a deleted diff row).
- **A cell taken out of a row** (a column removed) leaves the same blue line
  down the left edge of the cell that closed up, which down a column is one
  line.
- **A block removed beside the table** leaves that line on the table's edge
  (under its last row, or over its first), where a block would wear the bar:
  the table is the void's neighbour, and its edge is the part that is.
- **A table that is new** has no old table to be told from, and is marked as
  a new block is: the bar on the table.
- **A table only re-spaced in its source** (an agent re-pads every column
  when one cell grows) is not marked at all. It was, before: its lines
  changed.

A box is something there, a line something gone. The mark was a bar first,
down the changed cell's left edge as a block's is down its margin: a new row
was then a broken line of bars, and with the seam under a removed row a
table carried bars both ways. Lines along the rows only would have made a
new row one line, a new column a ladder of them, and a new row and a removed
one the same line in two colours. The outline treats rows and columns
alike, and what is removed is the only thing left that is a line.

A cell is what it shows: its content as rendered and how its column is
aligned. So a cell whose words are the same and whose emphasis changed is
marked, and re-aligning a column marks it down the column. The block's own
telling, a word diff of the block's text, was not kept for tables: it finds
no range for a change of emphasis, of case or of punctuation alone, and
then fell back to marking the block.

`diffTableCells` (`src/markdown-change-diff.js`) tells the old table from the
new as rows of cells. Rows the edit left alone pair off first. Between them a
new row is paired with the old row it shares at least half its cells with,
by the pairing that keeps the most cells alike, so an edited row beside a
new one is one changed cell and one new row and not two rewritten rows; what
is left pairs in order. The old table is the one a line the edit left alone
is a line of in both documents, which is what tells rows put into a table
from a second table written under it.

A mark outlives the write that made it (it ages over three Sends), and the
table goes on changing. A cell's mark is taken at its place while the cell
still reads the same there, else in its row where that row now is; a seam
between the two rows it lay between. A mark that finds neither is dropped:
a mark on the wrong cell is worse than none.

Where a change is, for turning the page to it out of a roll-up and for
knowing it has been seen, is the highest thing it marks: the cell, not the
table's first row.

A jump to a line (`landAt`) lands on the row the line is, or the row whose
source line or cells hold the quoted text; the header's line and the rule
under it are the header row. The row's cells carry the tint and the flash as
one band, the bar is on its first cell, and the page turns to the row. A
jump that names no row (text the table does not hold) lands on the table as
before.

Costs. An outline is four lines where a block's mark is one, so a table
with many scattered changes carries more ink than the page beside it. Cells
of different ages in one outline are shaded each by its own. A seam under a
row whose notes are open is drawn under the gap. In the table's own view nothing turns
to a change, as on a page being read: it pulses where it is.

`test/markdown-change-diff.test.js` covers the pairing;
`test/markdown-table-changes.test.js` what is marked for each kind of
change, in both copies, and what is not;
`test/markdown-viewer-landing.test.js` the row a jump lands on;
`test/e2e/md-table-change-cells.mjs` how the marks are drawn, the page
turned to, and the same in the table's own view.

## The document in one column (2026-12-06)

The spread is for finding a way around a document: two pages as wide as the
window makes them, which turn. A passage being read closely, commented on
and edited wants neither the second page beside it nor a turn under it. So
the document also opens as one column, in a view of its own: the left page's own
article, at a page's measure in the middle of the screen, scrolling
(`state.columnFocus`).

**It is the page's article, as a table alone is the page's table.**
`src/full-view.js` (once `table-inspector.js`) now serves both views: the
scroll element takes the screen, the right page is not shown, and the left
page's viewport scrolls. `md-full-view` is on the host in either,
`md-table-focus` or `md-column-focus` says which; the table's per-anchor
stylesheet that hides the rest of the document has no counterpart here,
since the whole document is shown. Everything the spread does to stand in
for scrolling stands down for both through one test (`fullViewState`), and
what is queued, pending or armed in the column is so on the pages, with
nothing carried across.

**A double click in the blank beside a block opens it on that block.** The
blank is the page's margins and the space between the pages
(`blockBeside`): a point outside every shown article's column of text, on
the article itself or outside it. The block is the one whose line is at
that height on the nearer page (`blockLevelWith`), and it is put in the
middle of the screen; one taller than the screen, by its head. On the text
a double click is still a word's, and between two blocks, inside the
column of text, it is nothing. The press that makes the second click is
cancelled there, or the browser would select the nearest word. The bar has
a button too, which opens the column where the left page is.

The window grows into full screen over about a second and the column
reflows at each size it passes through, so the block is put back where it
belongs after every layout for two seconds (`holdColumnPlace`), and the
reader's first press, wheel or key lets go of it sooner.

**Inside, it scrolls.** The wheel is the browser's (`handleSpreadWheel`
returns), and the keys that turned pages scroll by a line or a screen
(`scrollFullView`). A double click beside another block brings that one to
the middle, which is the same gesture meaning the same thing. Comments,
replies and edits are the page's: a composer opens under its block, a
cell's notes under its row, an edit's strip keeps to the bottom of the
screen while its block runs past it. The bar counts what a Send would take
and its press goes to the next one waiting (`goToNextWaitingInColumn`),
beside a Send and the button out.

**Three views, one name each.** The views are named for what is on the
screen (`VIEW_NAMES`): "Two columns" for the pages side by side, "Single
column" for this one, "Table only" for a table alone. A button
carries the name of the view it goes to, wherever it is: the band's bar
offers "Single column" and, with a table armed, "Table only" (it said
"Expand table", a verb among nouns); and the button out of a
view names the view under it after a back arrow, "← Two columns", or
"← Single column" for a table opened from the column (the arrow because
"Single column" alone, over a table, could be about the table's own
columns; it is hidden from the button's accessible name, which is the
view's). That button said Close, which told a reader
neither what closes (the view, or the document?) nor where they would be
after, and a table opened from the column made that two places. The
column's own way out has since become the terminal, "← Terminal only",
with "Two columns" a button beside it ("The column leaves for the
terminal", below). The names are since drawn as signs, and are the
buttons' names still ("A button wears its view's sign", below).

**A place is a block, not an offset.** The agent's write renumbers the
blocks and moves everything under what it added. The column keeps the first
block on the screen where it was (`columnPlaceAfter`, `restoreColumnPlace`,
by the id the refresh gives it, `anchorAfterRefresh`). Leaving, the pages
turn to the block in the middle of the screen (`exitColumnFocus`), so a
reader who scrolled on comes back to where they read to, not where they
left.

**A click on a line in the terminal opens it.** A diff row or a
`path:line` is a reader going to one passage, which is what the column is
for, so the renderer asks for it (`open({ view: 'column' })`) and a jump
that finds its target opens the column on the landed block, or on the
landed row of a table (`landAt`, `enterColumnFocus`). The pages are landed
on first all the same, so they are on the line when the column is left.
The landing's flash and its toasts follow the entry, and so are shown in
the column. A click on a path alone, or a jump whose target is not found,
names no passage to put in the middle: it opens in the view the reader
last had, which is the pages until the column has been used. The
keyboard was the terminal's when the click was made and is again when the
column is left, as it stays the terminal's when a jump lands on the pages.
The screen is asked for behind the file's read, not in the click's own
handler. Electron grants it all the same: a request the page made itself,
six seconds after the last input, was granted too.

A jump can name a range of lines (`open({ line, endLine })`; a review's
card, 2026-12-09). Each block the range reaches into, the innermost ones
(`findAnchorsForRange`), is marked as a landing, and in one table the rows
it covers. The column puts the span from the first one's top to the last
one's bottom in its middle, or a span taller than the screen by its top
(`putColumnPlace`, `place.to`). It opens in the column whatever view the
reader last had: the review asked for the combined view, and a card always
names lines.

**A table opens over it.** The column's measure is a paragraph's, and a
table of many columns is cramped in it, which is what a table alone
is for. A double click on a table's header row is the same gesture in the
column as on a page, and the table takes the column's place on the screen
the column has (`fullView.swap`): the host changes its class, its
stylesheet and what its bar's buttons say, and never gives the screen up,
so the window does not move. The column is put by inside the table's own
state with where its table was on the screen (`tableFocus.column`), and
Esc or the bar's button out goes back one view, to the column with its table
where it was (`exitTableFocus`). What takes the document away (the band
rolling up or closing, another document) or the screen (`onExit`, `all`)
leaves both for the pages the column was opened from.

Costs. An image did not open from inside it while a view was an element
with the screen: its viewer is another element, and one element has the
screen at a time. Filling the window, it opens over the column (below).
Nothing turns to an agent's change while it is up; the change pulses
where it is. The right page's copy of every block is still
in the document, laid out and unseen.

`test/markdown-column-view.test.js` drives entering, the keys, the
comment, the refresh, leaving, the jump and the table over the column in
jsdom, on stand-in boxes; `test/e2e/md-column-view.mjs` runs it in the
app: where the block lands, the wheel, an edit, the count, Send, the pages
it comes back to, and a table opened over it and closed again;
`test/e2e/diff-row-click.mjs` clicks each row of a diff in the terminal
and finds the column up on its line, and the terminal's keyboard after.

## The terminal beside the column (2026-12-06)

A passage is discussed with the agent while it is read: a question typed at
the prompt, its answer read, a comment left on the paragraph, the next
question. The column takes the whole screen, so each question meant leaving
it. The column's measure leaves the rest of the screen empty, and the
terminal is what that space is for (`src/terminal-dock.js`): the column
stands in the middle and the terminal fills the screen either side of it,
from the top to the view's bar. The right side is the live terminal, its
prompt at the bottom right; the left is what has scrolled out of the right.
The two read down the left and then down the right as one terminal.

The first build of this, the same day, had three parts: the terminal's last
sixteen rows under the column at the bottom centre, and what had scrolled
out of them in two panes beside the column above it. The typing was in the
middle of the screen, and that was all it had for it: the document lost a
third of its height, the panes stopped short of the bottom and left two
empty corners, and three boxes around a page did not read as one terminal.
Two sides read on from one another with nothing between, and the document
has the whole height. The prompt is in a corner; comments and notes on the
document are the usual way to talk about it, and the prompt is for the
question that is not about a paragraph.

**It is the terminal, not a copy.** A full-screen element is all the window
shows, so the terminal's own element (`#terminal`) is moved into the view
and moved back when the view goes (`place`, `unplace`). Its keys, its mouse,
its links and what the CLI draws are what they are at home, and nothing is
mirrored. The view is three columns over its bar (a grid on the view's
host, `full-view.js`): the dock puts its sides in the view's slot
(`.md-full-view-terminal`) and says how wide they are
(`--at-terminal-left`, `--at-terminal-right`), and the document's own
scroller is the column between them, its scrollbar at its own edge. The
sides are there from the first frame, sized for the screen the view is on
its way to, so the document does not move when the terminal arrives; the
terminal arrives once the window has stopped (`showTerminal`), because its
width is the screen's to set. A table alone had the view to itself, the
terminal home while one was up; since "The column is home" it has the
terminal under it (`swap`).

**Its height is never changed; its width changes once each way.** A CLI
that draws inline (Claude Code's default renderer, which is the supported
one) answers a change of size by repainting its screen, while the terminal
re-wraps what is above it. Where the two disagree, a stale copy of part of
the screen is left in the scrollback. (Since 2026-12-26 the copy a change
of width leaves is found by its text and taken out, `src/regrid.js`; the
one a taller screen leaves is not. Since 2026-12-28 the rows of the wider
terminal are kept too, and back when it has that width again.) Measured in the app with a resumed
Claude Code session, counting a phrase of the last reply with the
terminal's search before and after each change:

| change | cost | stale rows left |
| --- | --- | --- |
| shorter (65 to 15 rows) | 20 to 60 ms, one screen repainted | none |
| taller (15 to 65 rows) | the same | every row the taller screen uncovers, about 50 |
| narrower (264 to 92 columns) | the same; xterm's re-wrap under 50 ms at 5,000 lines, 100 to 270 ms at 100,000 | one line, or the screen's top rows when it held long lines |
| wider (92 to 264 columns) | the same | none with short lines, a block with long ones |

So the terminal keeps the rows it had, at the bottom of the right side
(`.at-terminal-dock-rows`). A side is usually taller than that, since the
window the terminal was in is seldom the whole screen: the rows above the
terminal's own are then drawn over it, from the buffer, as the left side
is. A side shorter than the terminal shows the terminal's last rows through
a window, kept on the last rows with anything on them (`emptyRowsBelow`,
`follow`): a CLI's prompt is at the bottom of its screen, a shell that has
just started has it at the top. The width is asked for once when the
terminal is first shown.

**The rest is drawn from the buffer.** The terminal is one element; the
rows above it and the left side are read from its buffer and drawn as text
(`src/terminal-rows.js`, `paint`): each cell's characters and colours, held
to the terminal's own grid so a CLI's boxes and tables line up, and
repainted row by row when a row's markup changes (`onRender`, `onScroll`).
The left ends where the right begins. The wheel over drawn rows scrolls the
terminal, and both sides move; a press gives the terminal the keyboard; the
text is selected and copied as text. They are rows to read: the terminal's
links, its selection and its cursor are not in them. (Superseded for the
selection, which is now the terminal's own, drawn in them: "The terminal is
commented on from the column".)

**Beside a page the terminal is light.** A terminal's own surface is the
darkest thing on the screen and a page the lightest, and the column view
puts one against the other down two edges. The terminal under an open
viewer is pulled toward grey for this (`--vb-term-dim`, `viewer-band.js`),
with a grey bar across the one seam; tried here, at that strength and
stronger, with frames and title strips in the bar's grey, it left two dark
slabs either side of the page at every setting. So the sides are the
terminal's surface turned over (`invert(1) hue-rotate(180deg)` on a side's
body): its ground becomes a near-white and its ink dark, and every colour a
CLI names keeps its hue and trades light for dark, the ones it gives as
numbers included, which a light theme given to the terminal could not do
for a CLI that was told the terminal is dark. A wash laid over the turned
surface (`mix-blend-mode: multiply`, outside the filter) brings its neutral
near-white to a cool `#eff3f9`, a step over the view's ground and a step
under the page, which stays the lightest thing on the screen (the surface
was the ground's own colour until the sides were given sheets; below, The
column in a frame). The band's measure is kept for what it was
tuned for: while the keyboard is in the document the terminal's ink is
eased toward its ground by `--vb-term-dim`, and is itself while the
keyboard is in the terminal.

**Each side says what it is and where its rows are**, in a line of words
at its top on its own surface. The left is named Scrollback and says how
many lines are above its first; the right is named Terminal and, scrolled
back, offers the way to where the CLI is writing. With the keyboard in the
terminal the line carries the session's hue under it, as the band's divider
does. A side's edge against the document was a hairline, and is no line
now that the sides and the ground are one frame (below, The column in a
frame).

**The sides are kept quiet.** A page beside two terminals is a page between
two walls of type: the terminal's letters are set tighter than the page's
and its bold is heavy, and at first the rows ran from a toned title strip
to the bar and from the side's edge to the document's. What quiets them, in
the order of what it does:

- *Air.* On its sheet the rows keep 16 pixels clear at the top, with what
  whole rows leave of the height added there, 10 at the foot and 20 at
  their left (`PAD_TOP`, `FOOT`, `PAD_LEFT`); the sheet itself stops a row
  or more over the bar (below, The column in a frame). The rows are then a
  block of text on a sheet, as the document's are on its page.
- *No row is faded.* The scrollback faded with age at first, its oldest
  rows at the top of the left the faintest (the side's ground laid over
  its rows, thinning downward). It was taken out on 2026-12-07: the rows
  it took the ink from are as likely as any to be the ones wanted, and a
  row that is in sight is there to be read. The count in the left's strip
  is what says there is more above.
- *A side pointed at is all there.* A pointer that moves over a side or
  turns its wheel there, or the keyboard in the terminal, brings its ink to
  full, so the quiet is for reading the document and
  costs nothing when reading the terminal. A pointer the side came up
  under does not count (`pointed`, not `:hover`): the double click that
  opens the column is in the page's left margin, where the left side then
  is.
- *Fewer lines and tones.* The words at a side's top had a strip of their
  own tone with a rule under it, which made four bands across the screen's
  top with the page's; they are on the side's surface now. The rule xterm
  draws down its scrollbar's strip is not shown, and the strip is 8 pixels
  clear of the rows (`GAP`), so a scrollbar that comes is in the margin
  and not against the letters: with the 2 past it, the right margin is the
  left's 20. Until 2026-12-21 it was against them.

A lighter bold was not to be had: the terminal's face here is Menlo, which
has a regular and a bold and nothing between, so a weight of 600 is drawn
as the bold.

**Every size is counted in the terminal's cells against the view.** The
user runs a 27-inch display at 1600 by 900 points and a larger text size on
every screen, and the app is used on laptops and under Windows scaling, so
no size here is a pixel count chosen for one screen (`planSides`, with the
terminal's 16-pixel face, a cell 9.63 by 19):

| what | rule | 1024×665 | 1280×720 | 1440×900 | 1600×900 | 1920×1080 | 2560×1440 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| sides | both when each holds 36 columns and the column between them 66 characters; else the right alone at 36 | right | right | both | both | both | both |
| columns | what a side holds, to 100 (`MAX_COLS`); 36 while the column is under its measure | 36 | 36 | 36 | 42 | 58 | 92 |
| column | its sheet: its measure, 680, or what the sides leave it | 614 | 680 | 642 | 680 | 680 | 680 |
| empty, left | what the right alone and the column at its measure leave over | 0 | 190 | | | | |
| rows, right | what fits on its sheet, with their air | 28 | 31 | 40 | 40 | 50 | 69 |
| rows, left | two fewer: its sheet stops short for the line carried under it | | | 38 | 38 | 48 | 67 |

The widths come from two limits and an order. The limits: the column's
line is 66 to 77 characters, from 87% of its measure (`PAGE_LEAST`) to its
measure, which is the width it is on the pages (702 pixels with its
scrollbar's strips, about 77 characters of its 17-pixel face); and a side
is 36 to 100 columns (`MIN_COLS`, `MAX_COLS`). The order, for a view of a
given width:

1. Both sides, the column in the middle, where both sides have 36 columns
   and the column 66 characters. The column has what there is up to its
   measure, and the two sides share the rest evenly, in whole columns, to
   100.
2. Else the right side alone at 36 columns, and the column what there is
   up to its measure, beside it. What is left over is empty, at the left,
   which brings the column as near the middle as it can be.
3. Else the terminal under the column, across the view, in the golden
   split's minor share of the height (38%, `UNDER_COLUMN`, the band's own
   split), and the column at its measure in the middle over it. A share
   too low for eight rows (`MIN_ROWS`) has no terminal: the column alone.

What rounding leaves, and what is past two sides of 100 columns, is the
frame's, round the column's sheet, which is never wider than its measure.
The two sides are one width, since they are one terminal's buffer, and
that keeps the column in the middle; the column is not sized against
them.

| points across | the view |
| --- | --- |
| under about 1000 | the terminal under the column, at 38% of the height; the column at 77, in the middle |
| about 1000 to 1090 | the right at 36 columns; the column 66 to 77 characters |
| 1090 to 1387 | the right at 36; the column at 77, with 0 to 296 empty at its left |
| 1387 to 1478 | both at 36; the column 66 to 77, in the middle |
| 1478 to 2710 | the column at 77; both sides 36 to 100 |
| over 2710 | both at 100; the rest the frame's |

The column in the middle is what the view is for: a page read in the
middle of the screen, where the eye rests. At the screen's left it reads
as a pane beside the terminal, and draws the eye off it. But not at any
length of line: the floor was set by eye on 2026-12-21, with the two set
side by side. Held to 50 characters for a day, the middle read short at
1280 by 720 (55 a line), and so did 64 at 1366 by 768, against the whole
line a little off the middle, which read better than was expected: 99
pixels off it at 1280 by 720, 56 at 1366 by 768. A left side of 36
columns was little to give up for it. The floor is one in every layout;
its value was the eye's (66 is also Bringhurst's ideal for a printed
page, a convention and not a measured one). The column's margins are a
share of its sheet, 48 pixels at its measure, so a narrower sheet keeps
its shape. Neither surface's type changes with the screen: a narrower column holds fewer
words a line, and its lines break at other words than on the pages,
which nothing depends on. The terminal's letters are a little larger than
the page's (its x-height 8.75 pixels to the page's 8.2), as code is set
larger than the prose around it: a CLI's lines are read a character at a
time, a page's a phrase at a time. Until 2026-12-21 the column kept its
measure wherever the right side could have 36 columns beside it, so a
screen under about 1460 points across, which is most laptops at a larger
text size and Windows at 125 to 150%, had the column at the left.
Thirty-six columns is the least a side is used at: Claude Code lays the last screen of its
transcript out again at the width it is given (a reply written at 164
columns reads as wrapped prose at 42, its table as a list, and both are a
table again at 164), so what is being read on a narrow side is a narrow
page and not a broken one; under that a line holds a few words. What has
scrolled above that screen stays as it was printed ("A thread is talked
over in the terminal" has the measurement). Measured on 2026-12-21 with
Claude Code 2.1.353 (Haiku) asked to edit a spec, at 1280 by 720 and
1600 by 900 (36 and 42 columns): its replies read as wrapped prose at both;
a table was a list or a narrow boxed table at 36 and a boxed table at 42;
a diff is the narrow thing at either, its code broken inside words, about
30 characters a line in the permission prompt and 22 in the transcript at
36, 36 and 27 at 42. Neither Claude Code nor Codex documents a least
width. A side is as wide as its columns need, to the pixel, and the
document has the rest. If the view's size changes under the docked terminal
(another display, a new resolution), the sides are laid out again for the
size it has (`arrange`), which costs the grid a change of width only if its
columns change.

Measured at 1600 by 900 with a resumed Claude Code session, on the first
build's 42 columns: the change of width is answered in 45 to 110 ms with
about 20 KB, the change back in 30 to 55 ms with about 5 KB, no task on the
page over 53 ms. Painting the drawn rows costs nothing that shows: 20,000
lines printed at once, 3,000 coloured ones, and 200 arriving a line at a
time each ran without a long task, at 55 to 60 frames a second with them
and 60 without.

**Nothing else resizes it while a view has the screen** (`hold`,
`release`). Going full screen used to re-fit the terminal to the growing
window and again to the shrinking one, under the view, where nobody saw it
and the taller screen left its fifty rows; every re-fit now asks the dock
first (`fitTerminal`). The width goes back when the terminal itself is next
in sight (`settle`): at once when the column is left for the terminal or
for pages that leave its bottom showing, and not while the pages' band
covers it whole, so going between the pages and the column costs nothing
however often it is done. A document opened from the column leaves one
view for another, and the release waits for the second (`leave({ follows
})`). What is left is the cost of one visit: a width in and a width out,
which with long lines on the screen leaves a few stale rows each way. The
two-screen redraw that would remove them is the CLI's to do. A stale row
can hold a review link, and the survey of the link's copies read the copy
more as the agent printing it again, which brought a review rolled up from
the three columns straight back up in them. A link sighted within a beat of
a change of size is now the repaint's (`REPAINT_MS` in sightings.js,
`test/e2e/review-resize-repaint.mjs`).

The width out is the grid the view found, asked for as that when the
terminal's box at home is the size it was (`settle`). A fit alone counts
the room in the cells of the grid it has, and the renderer rounds a cell to
that grid (its whole-pixel width over its columns): 9.643 pixels at 42
columns, 9.630 at 165. At 1600 pixels across the count falls within a tenth
of a column, so the fit from 42 columns gave 164 and the next fit 165, and
the CLI repainted twice.

**The keyboard is where the last click was, and one chord moves it.** A
key in the docked terminal is the CLI's, Esc and Tab included
(`terminalDock.owns` in `handleDocumentKeydown`); the find chord there
opens the terminal's own search (it was the document's in the first
build; below). A click on the document takes the keyboard back, and
the chord that elsewhere shows the viewer or the terminal
(`Ctrl/Cmd+Shift+O`) moves it from one to the other, since here both are
shown (`handleViewerShortcut`). Typing in it does not roll the viewer up,
as typing at home does (`withdrawViewersOnInput`): using the terminal there
is not leaving the document. A batch sent to the prompt puts the keyboard
in it.

Costs. Commenting on the terminal's output stands down while it is docked
(the freeze, the pill and the composer are drawn on the window, under the
view; superseded: "The terminal is commented on from the column"). The
blank beside a block that a double click
brings to the middle is now the page's own margin, between its text and its
edge; past that the screen is the terminal's, and a double click there
selects a word of it. The prompt is as narrow as a side: 43 columns on a
display at 1600 points, where the first build's terminal under the column
could not be wider either. What is turned over is everything on the
surface: a colour emoji or an image a CLI draws in the terminal is turned
over with it, and letters drawn light on dark and then turned are a little
heavier than letters drawn dark. A comment's composer and the rest of
what the view draws are the document's and sit over its column; the
search bar is over whichever of the two it searches.
Windows runs the terminal on its GPU renderer, whose cell is a device pixel
off the font's advance; the drawn rows space their letters to the cell for
that (`spaceRows`), and that path, like the filter over that renderer, has
not been run on Windows.

`test/terminal-dock.test.js` holds the dock to its promises about the
grid's size, the sides a view gets and what they show, on a terminal that
records what is asked of it; `test/terminal-rows.test.js` holds the drawing
of a row to its cells and colours; `test/markdown-column-view.test.js` runs
the column with that dock beside it; `test/e2e/md-column-terminal.mjs`
types in the docked terminal in the app, reads the pty's own resizes and
`stty size`, reads the two sides on from one another on a wide screen, and
lays the view out on five more screens from 940 by 700 up.

## Search in a view (2026-12-06)

The search bar is the window's (`#search-bar`, the renderer's), and a
view covers the window, so the find key did nothing in a table
alone or in the column. With a jump from the terminal landing in the
column, that was a reader with no search at the place they read most.

**The bar is drawn in the view.** The renderer asks the viewer where the bar
belongs (`getSearchHost`: the scroll element while a view is up, else
nothing) and moves its own element there when the search opens, and back
to the window when it closes (`placeSearchBar`). It is the same bar with
the same wiring; only its parent changes, and its place, since a view has
no title bar to clear (`.at-fullscreen-surface > #search-bar`).

**A match is scrolled to.** On the pages the spread turns to a match
(`bringIntoSpread`, which stands down in a view). In a view a match in
sight is left where it is, and one out of sight is brought to the middle of
what is clear: under a table's header row, which stays at the top
(`showMatchInFullView`). A search starts at the first match on the screen
or under it, as a browser's does (`searchIndexFromScreen`): the pages'
rule, the block nearest the middle, cannot tell one row of a table from
another, the table being one block. A page drawn again under an open
search (the poll, a comment resting) goes to no match in a view, which
keeps its own place.

**A table alone searches its table.** The rest of the document is
not on screen there, and a match in it could be counted and never gone to
(`collectMarkdownSearchMatches`). The column searches the document.

**A search does not cross between views.** Entering a view closed the
search already; leaving one now does too (`closeSearchForViewChange`). Its
matches are the view's and its bar is the view's child, which leaves the
document for a moment when the view ends.

**Esc closes the search first, wherever the keyboard is.** The viewer's
key handler runs before the bar's own, and with the keyboard in the bar it
used to run its whole Esc ladder as well: on the pages one Esc in the
field closed the search and rolled the band up, and in a view it would
have closed the view. An open search now takes the Esc and nothing else
does, and any other key typed in the bar is the bar's: no letter of a
query opens a comment on an armed block.

**A match is marked without a Range, and a step redraws nothing**
(2026-12-07; `wrapTextPiece`, `markCurrentSearchMatch`). The search runs
on each letter typed, after 150 ms, with no least length: a short word, an
id, two characters of Chinese are all things to search for. One letter of
this document (149 KB) has 7,607 matches, and marking them held the window
for 17 seconds on the pages and 38 in the column; in the session that
found it, 46 and 97 (`event-loop delayed` in the main log). Each match was
wrapped with a Range of its own (`surroundContents`), which had been so
since the first commit. A document adjusts every live Range at each change
made to it, and a Range is live until it is collected, so n matches cost n
squared; the column, which marked everything a second time to start from
the match on the screen, made it four times that. A match's text node is
now split by hand and put in its mark, a block's text nodes are read once
for all its matches, the marks are taken off with one `normalize` a block,
and the match the search is at is a class moved between marks that stay.
The same letter takes about 0.2 seconds in either view. The test counts
the Ranges a search makes, since a time would not hold on another machine.

`test/e2e/md-search-full-view.mjs` runs it in the app: the bar in reach in
each view, the scroll to a match far down, the table's count, Esc and
leaving. `test/markdown-column-view.test.js` and
`test/markdown-table-fullscreen.test.js` cover the keys and what is
searched in jsdom.

## A view fills the window (2026-12-07)

A table alone, the single column and an expanded image took the screen:
the element went full screen and the window with it. On macOS that is a
Space of its own and an animation each way, for what is a change of
layout, and it put the document's first and last lines at the edges of the
display, where they are hard to read. Full screen is the system's, by its
own button and gestures. So on macOS a view now fills the window and
leaves the window as it is (`viewsFillWindow`, `preload.js`): a window in
the middle of the screen keeps its title bar and what is around it, and a
window the user made full screen gives the view the whole screen, and
keeps it when the view is left. Windows and Linux kept the element's own
full screen for a few hours longer: their title bar is drawn inside the
window (`titleBarOverlay`), and a view over the whole window would have
covered it and its buttons. They fill the window too since a view begins
under the session's bar (below), and "full screen" in this document now
means the system's and nothing of ours: a view is the single column, a
table alone or an expanded image, filling the window.

**The view goes into the page's top layer, as a popover**
(`request`, `leaveTopLayer` in `src/full-view.js`; the image's panel in
`src/fullscreen-viewer.js`). A popover shown by hand is over everything in
the window, as a full-screen element is over everything on the screen, so
what is drawn into the view because it covers the window (the search bar,
the toasts, the terminal's sides) needs nothing new. It is there in the
same task that asks for it, cannot be refused, and comes out without
leaving the document: none of the waiting on the window's animation
applies, and the scrollers, the keyboard and the ranges inside the element
are not lost on the way out, as they are when an element is taken out of
the document to end its full screen. The defaults a popover is given (a
size to its content, a margin, a border, padding, the system's ink) are
taken off in the view's own rule, and a popover on its way out hands the
keyboard to what had it when it opened, which is undone.

Electron can keep an element's full screen inside the window
(`disableHtmlFullscreenWindowResize`), which would have been one line. It
was tried first and dropped: after a view opened that way, a window the
user then makes full screen never grants the next view (main reports the
element's full screen entered, the page is never told), and the view is
left in the band without its terminal.

**The terminal's room is planned by the window's width** (`fillsWindow`
in `src/terminal-dock.js`), where a view on its way to the screen is
planned by the screen's, and the terminal is docked at once, since the
view already has its size. A window narrower than the screen has the
sides that fit it by the same rules: both from about 1390 points across,
the right alone under that, and under about 1000 the terminal under the
column. A window that had no room for the terminal at all, and grows, has
it back (`asked`).

**A view begins under the session's bar** (`--at-view-top`, `index.html`).
At first it covered the whole window, the bar at its top included, and in
the place a document is read longest nothing said whose window it was or
what it had been asked. A view now begins where the viewer's band does:
under the pinned prompt and the hue line, and under the launcher's strip
while that is up. The view's backdrop, which would have covered them, is
taken off, the image's panel begins at the same line, the search bar in a
view is placed from it, and the bar's own popover is raised over a view
(`top-layer.js`). It costs a view 48 px of height, which at 900 pt is two
and a half rows of the terminal beside the column.

With the title bar no longer covered, every platform fills the window
(`viewsFillWindow` is true everywhere): a view cannot be refused, needs no
gesture, and never moves the window. The element's own full screen is
left in the code for a page with no preload (a harness), and has not been
run on Windows since.

**The bar is the same in every view.** Over a light view it is a black
bar across the top of a light page, the contrast the column's frame was
drawn to avoid, and two other ways were built or drawn and looked at:
turned to light as the terminal beside the column is, and in the lower
bar's grey. Both were left. The bar is the one thing in the window that
does not change between the terminal, the pages, the column, a table and
an image, and going between them is the commonest move there is: a bar
that changed with the view would flash at each one, and one that stays
is what says the window is the same window. A light bar would also have
pulled after it the lower bar and, in a window on macOS, the system's
own title bar over it, which is dark because the app is and is not ours
to draw while the window has one (it could be: by turning the window's
whole appearance with the view, or by drawing the title bar ourselves as
Windows does; neither was tried).

`test/markdown-column-view.test.js` and `test/terminal-dock.test.js` hold
the top layer and the planned width; the e2e tests read a view as up in
either layer, `test/e2e/md-table-fullscreen.mjs` asks the window itself
that it did not move, and `test/e2e/md-copy.mjs`, which runs the viewer
without the app's preload, still drives the element's own full screen.

## The column in a frame (2026-12-07)

The column's sheet ran from the top of the view to the bar: its last line
of words lay against a dark bar and its first against the edge of the
screen, both hard to read, and the two sides of the terminal stood as
panels either side of it with a line each.

**Three sheets lie in one ground.** The view's ground in the column is a
cool grey a step under the terminal's turned-over surface (`FRAME` in
`src/full-view.js`, `--at-side-strip` in `src/terminal-dock.js`). The
document's sheet and a sheet for each side of the terminal lie in it, the
sides have no line against the document, and nothing is drawn: each sheet
is lighter than the ground and its edge is the step down to it. The three
start level, 18 px down, which is the strip that names a side. The
document's stops 22 px over the bar: a little more under it than over it,
since a sheet set evenly in a frame looks low in it, and under this one is
a dark bar. (27 and 24 px were built first; 16 to 22 were tried over the
sheet, and 18 kept.) The bar under it all stays dark, the one base the
frame stands on; a light bar was tried and left the view with no bottom.

**The terminal's sheets stop higher, and the left's highest.** The right
is the side read first, since the CLI is writing there, and the left is
come to second for what went before: the reverse of the two pages, where
the left is read first and the right opens with the lines repeated from
it. So the repeat is on the left. The right's sheet stops one row of the
terminal over the document's, with the terminal's last row 10 px over its
foot. The left's stops two rows higher still (`LEFT_SHORT`), and under
it, outside the sheet and level with the right's last row, is the line
the right begins with, again (`.at-terminal-carry`, drawn from the same
buffer row as the right's first). A sheet with a line past its foot goes
on; the right's, with nothing under it, is where the terminal ends. The
line is not for picking out, and is not shown while the left has nothing
on it. It costs the left two rows. Tried and left: the line at the very
bottom of the side (it read as a footer), the line at the top of the
right (the right is not the side that goes on), and the line directly
under the left's last row at the row's own spacing (it read as the
sheet's last line; the gap is what sets it apart).

**A line the sheet's edge cuts is cut.** For a day the words faded into
the document's sheet over its last 14 px at the top and 20 px at the
bottom (the article's own sticky `::before` and `::after`), so that a
line the edge ran through was not sliced. It was taken out with the
scrollback's fade (2026-12-07): a fade takes the ink from a line that is
still being read, and a line cut by an edge already says the page goes
on, as its scrollbar does. Fading the sheet itself (a mask on what
scrolls) had been tried before that: the sheet lost its edge and the
frame with it. A mark for more beyond an edge that does not touch the
words (a shadow the frame casts on the sheet, an arrowhead in the frame)
was drawn and not built.

**A wheel on the frame scrolls what it is the frame of.** The ground over
and under the document's sheet is outside what scrolls; `handleSpreadWheel`
gives a wheel turned there to the column. A side is the terminal's from
its top to the bar, the ground under its sheet included: a wheel there
scrolls the terminal, and a press there gives it the keyboard.

The live terminal under the sheet (the three-way split again, as the
frame's foot) was weighed against this and left for after: it takes about
a quarter of the column's height at 900 pt, and the terminal is one grid,
so a prompt there is as narrow as a side (43 columns at 1600 pt).

`test/e2e/md-column-terminal.mjs` holds the frame to the sides (one
ground, no line, the three sheets' tops level, each foot where it should
be, the carried line level with the right's last row and the right's
first line, nothing laid over any words) and the wheels on it;
`test/terminal-dock.test.js` the left's rows and its carried line, and
`test/markdown-column-view.test.js` the column's wheel in jsdom.

## The column leaves for the terminal (2026-12-07)

The column with the terminal beside it is where a document is read,
commented on and talked over with the agent, and the pages stood between
it and the terminal: Esc in the column went to the pages, a second Esc to
the terminal, and the way back was the band, then the column's button.
The two places a reader goes between are the column and the terminal, so
they are now one step apart.

**Esc and the bar's button out roll the band up** (`band.hide()` from
`backFromFullView`): the terminal is home at its own size with the
keyboard. The button says where that is, "← Terminal only" (since an
arrow and the terminal's sign), the fourth of the views' names. The pages
are a button beside it, "Two columns" (`showPagesFromColumn`), and a table
opened over the column still goes back to the column.

**The view is the reader's until they change it** (`state.layout`, for a
window's life, not kept across a restart; until 2026-12-11, when the
three columns became the first view of every page: "Every way in is the
three columns, and a bar is pressed"). With the column as the view,
the band shown again is the column again (`onShow`, `resumeColumn`), on
the block it was left at, wherever that block is by then
(`columnPlaceNow` on the way out, carried across a refresh under the
rolled-up band by `anchorAfterRefresh`); a document opened from anywhere
opens in it; and the band's bar is seen only on the way through. "Two
columns" and the screen being taken away (`onExit`) make the pages the
view again. A place the column was merely put on and has since been
scrolled from is not where it is left: a hold past its time is not read.

**The chord goes the same way.** With the terminal beside the column it
moves the keyboard between the two, as before. On a screen with no room
for a side it rolls the column up for the terminal, and from the terminal
it brings the column back (`handleViewerShortcut`).

**The agent's content brings the column back, and leaves the keyboard.**
A band rolled up by a key typed at the terminal comes up again when the
agent is through; it comes up as the column, with what the agent wrote in
the middle, and the keyboard stays in the terminal beside it, where the
user was typing (`onShow({ byAgent })`, `keepKeyboard`). One rolled up by
Esc or the button is held up until the user acts (`heldUp`), as it was.

**What the window draws on itself is drawn over a view**
(`src/top-layer.js`). A view is in the page's top layer, over everything
in the document, so a notice, the hand-off pill, the IDE's notice, the
chooser of paths, the viewer selector and the sessions picker were under
it: the selector's chord did nothing in a view, and a notice was never
seen. Each is now shown as a popover while a view is up (`raise`), and
shown again when a view comes up over it (`raiseAll`), which is what puts
a top-layer element in front; the defaults a popover is given are taken
off in a rule of no weight, so each keeps its own styles. Closed, each
gives the keyboard back to whichever of the document and the terminal had
it (`focusAfterModal`); a session launched from the picker is typed at,
so on a screen with no side the column rolls up for it.

**The band's bar is under the column, so what it holds is in the
column's** (`barToView`, `barToBand`): the document's path, cut at its
head when it is long, the copy button, and the button for a table alone
when one is armed. The elements are the band's own, moved, so their state
and wiring are one. (The document's close was there too, a cross, until
"The column is home".)

**The drawn rows are the terminal's rows in what is done to them.** They
were text to read, select and copy, and nothing else of the terminal's
reached them.

- *Search.* The find chord with the keyboard in the docked terminal, or
  again from the bar of such a search, is the terminal's search
  (`openSearchBar('terminal')`); from the document it is the document's.
  Its bar is in the view over the terminal's side (`#search-bar.for-terminal`).
  xterm marks matches only on the rows it shows itself, so the dock is
  given the matches by buffer row, each on the row its marker is on now
  (`dockMarksByRow`), and draws them into its rows as `<mark>`s
  (`rowHtml`'s `marks`), the carried line included. A search of either
  kind closes on a change of view.
- *Links.* The pointer's cell in a drawn row is found from the row and the
  grid (`terminalDock.cellAt`), and from there a drawn row is a row:
  the same matcher, the same press (`handleTerminalPress`, also bound in
  the capture phase on the document, since the band stops a press from
  bubbling out of it), the same wait for a double click. The link under
  the pointer is picked out by an element laid over its cells
  (`terminalDock.pick`) and not by drawing the row again: a row drawn
  again loses the text selected in it, and a double click on a link is the
  first press of a selection. Nothing is picked out while a button is
  down or text is selected in those rows.

**An image opens over the column** (`imageOpensOverColumn`): its panel is
a popover too, and goes over the view. The notice a runbook raises is placed on the page that is shown
(`lastShown`).

Costs, and what is still not there.

- Commenting on the terminal's output is not available while it is
  docked. The freeze, the pill, the bubble and the footer are placed on
  the window against xterm's own rows, and most of what is on screen in
  the column is drawn rows, which are the page's. It is a build of its
  own, not a move. (Built since: "The terminal is commented on from the
  column".)
- The resume hint's band and the notice strip are under a view; the
  session's bar and the launcher's strip are over it ("A view fills the
  window").
- Windows and Linux fill the window as macOS does, so the column coming
  back by the chord or by the agent's content is never refused for want
  of a gesture, as an element's full screen would have been. None of it
  has been run there.
- In drawn rows a link is marked only under the pointer, where xterm's
  rows keep theirs underlined; a copy is the page's (no joining of
  wrapped lines, no trimming); right-click paste of a word and the middle
  button are xterm's only. After a dock's width changes with no change of
  the window's, a link's cells can be a redraw behind.
- The band's signals (the unseen hue, the pulse of a refresh) are on a
  bar the column covers; the column has no count of where the reader is
  in the document, as the pages' bar has.
- The pages are reached from the column by the button only.

`test/markdown-column-view.test.js` holds the ways out and back, the
remembered view, the place across a refresh, the agent's reveal and its
keyboard, the bar's contents and the find chord's two meanings;
`test/viewer-band.test.js` the band's side of a reveal;
`test/top-layer.test.js` the raising; `test/terminal-rows.test.js` and
`test/terminal-dock.test.js` the marks, the cell under a pointer and the
picked-out link. In the app, `test/e2e/md-column-view.mjs` goes out to
the terminal and back and presses the bar's buttons;
`test/e2e/md-column-terminal.mjs` searches the docked terminal, hovers
and presses a link in the drawn rows, and opens a notice, the selector
and the picker over the column; `test/e2e/click-vs-comment.mjs` opens a
bare path in the view last used.

## A button wears its view's sign (2026-12-07)

A button that goes to a view carried the view's name in words: "Single
column" and "Table only" in the band's bar, "Two columns" and "← Terminal
only" in the column's. Four names in two rows of buttons were a line to
read at each glance, beside a copy button that is a sign and one word.

**Each view has a sign, and its button wears it** (`VIEW_SIGNS`,
`signViewButton` in `src/full-view.js`): a prompt in a window for the
terminal, an open book for the two pages that turn, one page for the
single column, a grid for a table alone. They are drawn in the button's
ink on a 16 by 16 grid, 15px in a view's bar and 14px in the band's
smaller buttons. The single page has two lines of text, not three: at
14px three ran together.

**The name is still the button's.** It is the button's accessible name
and the first words of its hint ("Single column: the document in one
column, …"), so a sign not yet learned is named by resting on it, and the
tests and a screen reader find the button by the name it had.

**The arrow is kept where a view goes back.** A table alone is opened
over a view and its button out goes back to that one: an arrow, then that
view's sign. The column's way out was not a way back, and wore the
terminal's sign alone, as the two columns beside it wear theirs; since
"The column is home" it is the view's one way out, and has the arrow
too.

**The buttons are where they were, and as many.** One control of the
three views with the one on screen lit, the same in both bars, was drawn
and not built: it would add a button for the terminal to the band's bar
and a lit one that does nothing to each. A sign with a short word beside
it was drawn too, and gave back the width the words took. (The column's
bar has one button fewer since "The column is home".)

Tests: `test/markdown-column-view.test.js` and
`test/markdown-table-fullscreen.test.js` read each button's name, sign
and hint; `test/e2e/md-column-view.mjs` measures the signs inside their
buttons, in the band's bar before any view has been opened and in the
column's.

## The column is home (2026-12-07)

The single column, the terminal beside it, is where a document is worked
on: it is the one view with both in sight. The other views did not say
so. A table alone and an expanded image had the window to themselves and
went back to whichever view they were opened from, the column's bar had
two ways out (the terminal's sign, which rolled the document up, and a
cross, which closed it), and a table was the one place a question to the
agent could not be typed beside what it was about.

**Each view has one way out, and they lead one way** (`name` in
`src/full-view.js`): a table alone and an expanded image to the column,
the column to the terminal. It is the first of the buttons in the view's
bar (the last until 2026-12-10, below), an arrow before the sign of where
it goes, and Esc with nothing left to back out of does the same
(`backFromFullView`). (The column's is a press on its bar since
2026-12-11, and no button: "Every way in is the three columns, and a bar
is pressed".) The two columns are the document's other view, a
button of their own in the column's bar, its last, and not on a table's:
from a table they are two presses away.

**A table opened from the pages is left for the column**
(`enterTableFocus`). The column it will be left for is made as the table
opens, with the table in the middle of its screen (a table taller than the
screen shows its head); the view is the column from then on
(`state.layout`), so a table rolled up with the band comes back as the
column on that table too. One opened from the column goes back to the
column as it was, as before. **An image is the same** (`columnOnClose`):
expanded from the pages it closes to the column on the image's block, the
image still the selection, as it is when the column is what it was
expanded from. A page with no preload (a test harness) takes the screen
itself for an image, cannot take it again unasked for the column, and gets
its pages back.

**The column is never closed from its bar.** The cross is gone. At the
corner of a view that fills the window it read as the window's own close,
and it was the one press in the column that lost work: queued comments,
resting replies and an open edit all go when a document closes. Left for
the terminal, the document is rolled up with all of it kept, and is the
column again where it was left when the band is shown or the agent's next
content brings it up ("The column leaves for the terminal"). A document
is closed from the band, on its handle or its bar, or by opening another.
Tried on the way and left: the column's way out closing the document, with
a second press asked for when something was unsent, and Esc in the column
moving the keyboard to the docked terminal. Both made the column's two
ways out do different things, and the first made leaving a thing to think
about.

**A document rolled up over unsent work says so**: the terminal's row counts
it, by the document's name, and its Send takes it ("What waits is the same in
every bar"). The handle flashed slowly in amber for it until 2026-12-27; the
row says the same in words, and is there for as long.

**A table alone has the terminal under it** (`.md-table-focus` in
`src/full-view.js`; `planUnder`, the `under` side in
`src/terminal-dock.js`). The view is two rows over its bar: the table in
the upper half, scrolling both ways under its header row, and the
terminal in the lower, one side as wide as the view, with no rows drawn
over it and no scrollback side. Halves and not the golden split's shares:
the smaller share was too few rows for a terminal, and a table's gain
alone is its width, which the half keeps. The terminal is as wide as the
view and not held to the measure it has beside the column (`MAX_COLS`):
wide output is what is looked at beside a wide table. A three-column
row of sides under the table, the terminal at the width it has beside the
column and so never resized, was built and compared, and read as the
column's furniture under a thing that is not the column. The sheet stops
the frame's own measure over the bar, a row lower than a side beside the
column does. A half too low for eight rows has no terminal, and the table
has the view (a window about 520 high at the default type size).

Costs, and what is still not there.

- A table opened and closed changes the terminal's width twice, to the
  view's and back to the side's (once from the pages: the view's width is
  the terminal's own less a side's margins). A CLI that draws inline
  repaints at each, and can leave a stale row or two in the scrollback
  ("The terminal beside the column"). Its height is still never changed.
- An open edit's note is docked on the foot of the table's half, where it
  covers more of the rows in sight than it did on a whole window.
- An expanded image has no terminal: it is looked at and closed.
- Commenting on the terminal's output is still not available while it is
  docked ("The column leaves for the terminal"), and with the column as
  the place to work that is now most of the time. (Built since: "The
  terminal is commented on from the column".)

Tests: `test/markdown-column-view.test.js` (one way out per view, the
roll-up over unsent work, the terminal under a table and its two changes
of width), `test/markdown-table-fullscreen.test.js` (a table's way out),
and `test/terminal-dock.test.js` (`planUnder`, the under layout and back). In
the app, `test/e2e/md-table-fullscreen.mjs` and `test/e2e/md-column-terminal.mjs`
measure the halves and leave a table for the column from the pages and
from the column, `test/e2e/md-column-view.mjs` leaves the column with a
comment queued and reads the terminal's row, and `test/e2e/md-image-column.mjs`
closes an image to the column from both views.

## The terminal is commented on from the column (2026-12-07)

The column is where a document is worked on, with the terminal beside it,
and the one thing the terminal could not do there was the thing done to it
most: have a passage of its output picked out and commented on, with the
output held still meanwhile. Talk with the agent that goes back and forth
is better had in the terminal than in a document's threads, so the
terminal beside a document has to be the whole terminal. It now is, beside
the column and under a table alone.

**There is one selection, the terminal's.** Most of what a view shows of
the terminal is rows the dock draws from the buffer, which had the page's
own selection, and the terminal's own rows had xterm's: two selections
that knew nothing of each other, with every comment function written
against xterm's. The drawn rows now take no selection of the page's
(`user-select: none`) and show the terminal's: the dock asks for the marks
of the rows it draws (`marks(first, last)`, `dockMarksByRow` in
`src/renderer.js`), which are a search's matches, the selection, and the
highlight of each comment set aside, and draws them as `<mark>`s in the
row's text, the selection in xterm's own colour. A press on a drawn row
sets the terminal's selection (`handleDrawnRowsPress`, `terminal.select`):
a double click a word, a triple click a row, a drag from the cell pressed
to the cell under the pointer, on either side and into the terminal's own
rows. A drag that begins in the terminal's own rows is xterm's until it
reaches a drawn row, where it is taken over the same way
(`onTerminalDragMove`; setting the selection ends xterm's own drag). So
the copy chord, the word snap, the pill and the comment's quoted text are
the ones the terminal has at home, with nothing written twice.

**What a comment draws goes over the view, by its passage.** The pill and
the composer are raised into the top layer (`src/top-layer.js`), where the
view is. They are placed from where a buffer row is on the screen, which
only the dock knows: `rowBox(row)` answers for a drawn row on either side
and for a row of the terminal's own that its window shows, and with
nothing for a row that is not in sight (`terminalRowBox` in the renderer
asks it while docked and works it out from xterm's screen at home). A
caller that has just scrolled the terminal asks before the frame that
draws the rows again, so `rowBox` draws them first.

**The view's bar counts and sends for both.** The terminal's own footer
stands down while docked, since it is drawn on the window under the view.
What waits on the terminal is in the bar's count, after the document's
("2 comments · 1 on the terminal"); the count's press steps through the
document's and then the terminal's (`stepWaiting`), opening each, and a
passage that is on the screen stays where the reader has it while one that
has scrolled away is scrolled to. Every Send is a Send all, of both kinds,
in one message: a Send of the document's carries the terminal's comments
before its pointer (`lead`, `pasteMdPointer` in `src/main.js`), Enter in
the terminal's composer goes the same way when anything of the document's
waits, and with only the terminal's waiting the bar's Send is the
terminal's own batch. The composer's button says how many it takes. A
press on the terminal's rows rests a comment being written in the
document, and a press on the document sets aside one being written on the
terminal, as a press elsewhere does to each at home. A Send leaves the
terminal scrolled where the reader had it, as at home.

**Held output is said in the bar, at its end.** At home the row at the
terminal's top says the output is held. Beside a document both sides of
the terminal stand still, and the place a reader looks for what has not
come is the terminal's last rows, at the lower right; the bar under them
says it there, with whether more has arrived since and a button that lets
it go (`setTerminal` in `src/full-view.js`). Esc with the keyboard in the
terminal lets it go too, before the CLI has the key. In a bar too narrow
for everything the document's name gives way first, then these words;
what waits to be sent is never cut or folded.

**How long it is held is the reader's attention.** At home a comment
being written or set aside holds the output until it is sent or dropped,
and that is unchanged. Beside a document that would leave the agent's
output held, out of mind, behind a comment set aside an hour ago while
the reader works in the document. There, a comment set aside holds the
output only while the reader stays with the terminal: a press, a wheel or
a key in the document lets it go after the quiet stretch
(`noteAttentionOnDocument`, `TERMINAL_FREEZE_IDLE_MS`). An open composer
holds it wherever the reader is.

Costs. A highlight can outlive its words once the output is let go (open
questions). Under a table the terminal has only its own rows, so a
passage that has scrolled out of them is scrolled back to be commented
on. In a window too narrow for a side the terminal is under the column,
at the golden split's minor share, and in one too low for that there is
none. The two pages are as they were, but for one page in a narrow window. None of this
has been run on Windows or Linux.

Tests: `test/terminal-dock.test.js` (the rows take no selection, the marks
asked for and drawn, `rowBox` on both sides and out of sight),
`test/markdown-column-view.test.js` (the bar's count with the terminal's,
the held notice and its button, the count's step to the terminal). In the
app, `test/e2e/md-column-terminal-comment.mjs` drags, double and triple
clicks in the scrollback, drags from the left side into the terminal's own
rows, reads the pill and the composer over the view at their passage,
holds a stream and lets it go three ways, sends both kinds in one message
from the bar and from the terminal's composer, leaves for the terminal
alone and comes back, and comments under a table;
`test/e2e/md-column-terminal.mjs` copies a word picked out of a drawn row
with the terminal's chord.

## A thread is talked over in the terminal (2026-12-08)

A thread is a narrow place beside its passage, in plain text, and it
stays with the document: right for the agent's reason in a sentence or
two, and wrong for a question with its options, a set of proposals, or a
diff. The terminal is beside the column and is where the user and the
agent talk. So what a thread needs from the user is asked in the
terminal, the thread says only that it was, and each side leads to the
other. Nothing is written twice: a question copied into the thread would
be a second text to read and compare, shown a hand's width from the
first.

**A thread has a number, and `anchor:14` is its name in the terminal**
(`src/thread-ref.js`). The number is given when the thread is sent
(`numberThreads`, from `md-add-threads` and `md-add-message` in
`src/main.js`) and written on the thread in its store as `ref`, where the
agent's tool reads it. There is one counter for the app, on disk, so a
number names one thread across documents, windows and restarts: a record
per number in `thread-refs/` in the app's data folder, holding the
document and the thread, claimed by creating the file exclusively as a
session's id is (`claimThreadRef` in `src/thread-ref-index.js`). Windows
are separate processes and the claim is what keeps two of them from the
same number. A store read puts back a record that is missing and repoints
one whose document has moved (`keepThreadRefs`); a number that another
thread holds, as in a store brought from another machine, is left with
that thread. Every thread a send hands to the agent has a number, one
already in a document included when it is followed up, so the agent's
guide has no case for a thread without one: older AgentTerm and older
agent-threads are not supported (the user's call in review, 2026-12-08).

**The agent says it asked with one event**, in place of a reply:
`{"thread": …, "status": "asked"}` (`src/agent-journal.js`), which the
kit's `journal.py ask THREAD` writes. It is merged as a message of the
agent's with no body, so the thread waits on the user, and no reminder
is sent for it. (It was `"via": "terminal", "status": "open"`, written by
`block THREAD --terminal`, until the states were renamed: "A thread's
state is whose move it is" below.)

**Something shown there, with nothing asked, is marked on its reply**
(the user's ask in review, 2026-12-08): `reply THREAD TEXT --terminal`,
or `resolve THREAD --terminal` when the thread has no other reply, writes
`via` and asks nothing. The merge tells the two apart on the
message (`asked`, set by an ask), and the row
after the reply's words reads "Shown in the terminal" where a question's
reads "Asked in the terminal". Only a question is counted in the bar.
Left out: AgentTerm finding each thread's reference in the terminal's
output and drawing the row by itself, which needs no flag from the agent
but comes and goes with the scrollback and is gone after a restart.

**In the document the thread shows one row** under the user's comment,
which leads to the question (`buildViaTerminal` in
`src/markdown-viewer.js`). A press scrolls the terminal to the reference
and marks it (`revealThreadRefInTerminal` in `src/renderer.js`): beside
the column the terminal is in sight and only scrolls; from the two pages,
at either size of the band, the column opens on the thread, its card in
the middle, and the passage is marked once the terminal is beside it,
found again there since its rows moved with the width (`toColumns`,
`whenTerminalDocked`). That is since 2026-12-10, the user: a thread is
talked over in the combined view, not the terminal alone, where the
document rolled up for it until then. The passage is looked for first,
so one that is gone changes no view. The mark is the colour of a search's
current match and stays until the next press or key, as that match stays
while its bar is open. It was on a timer of 1.8 s at first, and the eye,
on the document when the row is pressed, could come to the terminal
after it had gone; a wheel leaves it, to read around it. The passage is
found by reading the buffer from its end for the reference, so neither
side keeps a record of the other, and the latest mention is the one
shown: a thread with a question and something shown both still in the
buffer is led to the later of the two by either row. A reference that is
not there (the agent's event came before its
words, or the output has left the buffer) is said. The view's bar counts
these threads before what is unsent (as "needs you" since the rename),
and the count's press stops at each.

**In the terminal the reference is a link** (`thread_ref` in `patterns`),
on the terminal's own rows and on the rows the dock draws, in the live
output and in the scrollback. It has the shape of a file and a line, and
is listed before them. A plain press acts at once, as a web link's does
(`PLAIN_CLICK_PATTERN_NAMES`): it asks main for the number's document and
thread (`md-thread-ref`), opens the document in the column if it is not
there, shows it if it was rolled up, opens the thread's card (a resolved
one out of its fold), brings it to the middle of the column and marks it
(`showThread`). The keyboard stays in the terminal, since the press was in
a conversation there. The mark is put back by each render while it lasts
(`markShownThread`): the thread rows are built again when the band comes
up.

**A terminal moved while it has the keyboard keeps it.** Docking moves
the terminal's element, which drops the keyboard, and it was handed back
at once, while the side's rows were still hidden, where a focus does
nothing. The viewer then found the keyboard nowhere and took it. The dock
now hands it back when the sides are shown (`owedKeyboard` in
`src/terminal-dock.js`). This also held for a document opened from the
terminal by any other route with the keyboard meant to stay.

**The bar's buttons keep their width.** The count is longer with these
threads in it, and in a window 1,000 points wide the document's name is
cut to make room. A button that could give way then gave a fraction of a
pixel, which folded the copy button's two words onto two lines and made
the bar taller. Buttons in a view's bar no longer shrink or wrap
(`src/full-view.js`); the name is what gives way.

**What Claude Code redraws**, measured for this (2.1.339, its inline
renderer, in a bare pty of 40 rows): on a change of width it repaints its
last screen only, in 2 to 5 KB, without clearing the scrollback. A table
that is still its latest output is drawn again for the new width, as a
table at 164 columns and as a list of records at 43. A table first
printed at 43 columns is, by its content, a list of records or a grid
with cells cut inside words. A table above the last screen is never
drawn again, and its redraw key repaints the screen only. So a table
asked for in a 43-column side is not reliably readable there, and
widening the terminal mends only one that is still on the last screen.
The agent's guide says nothing about tables in the terminal yet; this is
what there is to decide it with.

Costs and what is not built. A thread has no action that starts a talk
about it in the terminal (its reference put in the prompt); the user
writes the reference, or answers a question the agent began. From the
two pages the row and the link both lead to the three columns
(2026-12-10). A full-screen CLI's alternate screen is not searched. Two copies of
one document carry the same threads and numbers, and a number then leads
to the copy read last. The agent's side is the guide in agent-threads
(`md/user-intent.md`, "Threads and the terminal"), on that repo's main
since 2026-12-08. It was in the document runbook alone, the contract
being shared with reviews (the user's call in review), until reviews
asked in the terminal too and it moved into the contract ("A thread's
state is whose move it is"). No real agent had been
run through it when this was written: the tests play the agent's part.
None of this has been run on Windows or Linux.

Tests: `test/thread-ref.test.js` (what is and is not a reference, the
claim, the records kept), `test/agent-journal.test.js` (the event),
`test/markdown-terminal-thread.test.js` (the row, its press, the notice,
a thread shown from its reference), `test/markdown-column-view.test.js`
(the bar's count and its step), `test/patterns.test.js` (the reference
against a file and a line), `test/terminal-dock.test.js` (the keyboard
handed back once the rows are shown). In the app,
`test/e2e/md-terminal-thread.mjs` sends a comment for real and reads its
number in the store and its record on disk, prints the reference in the
shell and writes the agent's event, reads the row and the count, goes
from the row to the reference in sight and scrolled away, from the
reference to the thread with the column up and with the terminal alone,
and reads what is said for a number nobody sent and for output that is
gone.

## A review in the three columns, and the view's name (2026-12-08)

The column view was the document's alone. A review is worked on the same
way, a comment answered in the terminal and the answer read there, and on
the band's page the terminal is a few rows under it. The user asked for the
view for reviews, with the diff then vertical and the outline away, and
then for a name that says what the screen shows.

**The name is "Three columns".** It was "Single column", the document's own
count, on a screen that shows three: the terminal's scrollback, the
document, the terminal. The views are named for what is on the screen
(`VIEW_NAMES`), so the count is the screen's. In a window too narrow for
both of the terminal's columns (under about 1,480 points at the default
font) the view has the document and one column of the terminal, and keeps
its name: the alternative was a name that changes with the window. The sign
was the old one, a page between two strokes, until 2026-12-09, when the
user found it did not look right: the loose strokes read as stray marks
beside the bar's closed shapes. It is now a frame in three panes, the
middle the widest (`VIEW_SIGNS`). Rendered beside the table's sign in the
bar it stays apart from it, vertical panes against a header row and a
column. Not taken: three panes apart and three bars of near weight (read
as bars of anything), a taller middle page between two short panels
(reads as a phone buzzing), the middle pane shaded (the one filled sign
among line drawings), text lines in the middle (crowded at 15 px). The
band button's class is `md-three-columns`. On 2026-12-11 the user asked
whether one sign could keep the three panes with equal sides and also
show a document in the middle and the terminal's caret at a corner. It
was drawn eight ways and rendered pixel for pixel at four screen
densities: the caret under a shortened right divider, with and without
two or three text lines; the panes whole with a thin caret inside the
right one; the frame's lower right corner opened for the caret. Each
was busier than the three panes at 15 px, and at one device pixel per
point the lines and the caret ran into the dividers. The user kept the
sign.

The two pages (the band at full) have the full views' bar since
2026-12-09, at the user's word that the three columns' bar sat better: as
tall, on the same dark ground, with the same buttons and type, and down at
the window's bottom edge (the band used to stop a few pixels short and
take the sliver under it into its bar, `.vb-edge-catch`, now gone). At
full it has no button out (2026-12-10, the user: a click on the bar rolls
it up, so a button to the terminal is not needed, and the three columns
are the view to encourage, not the terminal alone): a click on the bar,
or Esc, rolls the band up and keeps the page, and the bar's hover says
so. ✕, which closes the page, is on the bar at the split size and on the
rolled-up handle. Until then a button at the bar's end went to the
terminal alone, as the three columns' way out does. The view to go to is
the last button in both bars, in the corner, and the copy button is
before it in both, so going from one view to the other and back is one
place on the screen; the three columns' way out, which the pages' bar
does not have, is before them. With the way out last, as it was, the
three columns' button would have moved into the corner the columns' way
out holds, and a second press there would have left for the terminal. The hub's dot (`src/stream/stream-indicator.js`),
whose corner the bar now covers, is at the bar's end over either view,
level with the buttons, with room left for it; it and its toasts are
raised over a full view (`src/top-layer.js`).

The bar is 32 px since later that day, with buttons of 23: at 39, with
the same buttons in it, it was a heavier dark band under the light page
than its three or four buttons needed (the user asked for it narrower;
34, 32 and 30 were tried on the demo frame, and at 30 the buttons' text
was squeezed). The image's bar (`src/fullscreen-viewer.js`) is the same
size, and the dot is raised over it too and has room at its end, which
it lacked before: the image used to cover it.

The full views' bar has the session's hue along its top since
2026-12-10, as the band's bar always had: the user found the line on the
pages' bar and not on the three columns', a document's or a review's,
which share the bar. Without it, going from the pages to the columns
changed the bar after all. It is drawn in the bar's top pixel (an inset
shadow, where the band's is a border with a pixel under the buttons to
match), so the bar keeps its 32 px and its buttons stay where they were.
The image's bar has none: it sits on the image's dark ground, where the
band never is.
In code, "column" is still the document's column in that view
(`md-column-focus`, `enterColumnFocus`, `isColumnView`), which it is.

**A review's three columns are the web band's content in the top layer**
(`src/web-column-view.js`). The page is a `<webview>`, and one moved in the
document loads its page again, so the element that takes the window is the
band's content, where it is, as a popover. The frame is the document's
(`FRAME`, the bar, the terminal's slot), and the dock is told the page's
width as a number, since there is no column of this document to measure
(`reserve`, `page`): the same 702 a document's column needs, so the
terminal is as wide beside a review as beside a document. The page's ground
is set to the frame's while the view is up (`insertCSS`), so its cards lie
in the frame as the terminal's sheets do. The page lays itself out for the
width by its own stylesheet
([review-comments-design.md](review-comments-design.md), "A narrow page is
one column"), and its place is kept across the change of width
(`KEEP_PLACE`: the first block in sight is put back where it was).

A double click off the review page's words is the document's double
click beside its text (2026-12-09): the three columns with the block it
was level with in their middle, and in them that block brought to the
middle, smoothly. Off the words is read from the point, not from the
element under it (`pointOnText`, the letter before or after the caret
there): a review's cards fill its width, so what is beside its text is
mostly theirs, their margins, the rendered markdown's box, the end of a
short line. The first version took only the page's ground (`body`,
`main`), which is the thin strips between and beside the cards: on two
real reviews, a fifth of the blank points, and the user's double clicks
landed in the rest. In code a line's indentation and the spaces after
its last character are blank too (`besideCodeLine`), since they look it
and selecting them is of no use; a space between two words stays text,
so a double click that misses a word by a little still selects it. The
user wants the combined view encouraged, so the blank is taken
generously. On the words a double click selects the word, as on a
document (it selected the paragraph until the review's clicks became a
document's, later the same day), and what has a click of its own keeps it: the outline, a
banner, a line's number, a thread, a field, a link or a button. Inside
the text, between paragraphs or past a short line, the document leaves a
double click alone and the review takes it; the review has no margin of
its own to take it in. The page finds the block (of those the
height crosses, the nearest across, so beside a change shown side by side
it is the click's side and not a thread under the other side's line) and
holds it; the host opens the view and says when (`rv-column-at`,
`rv-centre`). The place kept across the change of width stands down for it,
as for a thread shown (`rvPlaceGiven`, which was `rvThreadShown`). The
centre is the browser's, under the page's own `scroll-padding-top`. A page
just given the columns' width centres the block again on each resize for
a moment, until the reader's own press or wheel or the next block brought
to the middle (`stopRecentring`): a late resize had brought back the
block before, under a second double click.

**The view is the reader's, across both viewers.** Asked for, it is how
reviews open until the band's page is asked for again: the band rolled up
comes back in it, and the next review opens in it. A review opened while a
document is in its three columns opens in them, and a document opened from
a review's opens in them (`readerInColumns` in `src/renderer.js`). A review
is rendered before it is shown, a second or two with no view up, in which
the terminal would be given its own width back and then the columns' again;
the dock is told a view is coming and keeps the width until it has
(`expectView`), eight seconds at most. A view that leaves after another has
taken the terminal takes away its own sides only (`undock(slot)`): a
document opened from the terminal beside a review enters before the review
is closed.

**The keyboard.** The chord moves it between the page and the terminal, as
between a document and the terminal (`viewOverWindow` answers for whichever
viewer has the window). Opening takes it from nobody, since a review opens
by itself for the agent's link; the band's button and the band shown by
hand give it to the page. Esc in the terminal beside the page is the CLI's
(`keepsEsc`): the band's own Esc rolled the review up from anywhere in the
window.

**The bar** has the page's name, the terminal's held output, the count of
what waits, the way out to the terminal alone, the outline, and the band's
page ("Two columns": old beside new) last, where the band's bar has the
three columns.

**The count is of what is the reader's to act on**, as a document's is
(`syncWaiting`): asked the same day, since a review is some fifteen
screens in this column and each of these is a circle on a heading or a card
under a line. The page says what waits in it with every redraw
(`rv-pending`, `waitingItems` in the review overlay): the decisions not
confirmed, the threads the agent has handed back (`open`, its word last),
and the threads holding words no Send has taken, which is the number the
page's own "Send all (n)" has. The bar writes them in that order, then the
comments waiting on the terminal. (Since 2026-12-27 it has a document's
words, by kind; "What waits is the same in every bar".)

- **The count's press goes through them**, in the page's order and then the
  terminal's, round and round (`stepWaiting` on both sides, as in a
  document's view). The page puts the next one in its middle and pulses it.
  It remembers what it showed by its thread or heading and not by its
  element: a press on the bar gives the window the focus, the focus reads
  the store again, and every read draws the cards again, which dropped both
  the place and the pulse.
**A Send beside the terminal takes everything a Send can, wherever it is
pressed**: the bar's, the page's own, the terminal's composer's. Beside a
document that is one function in the window (`submitMarkdownThreadsWithTerminal`),
since the document is the window's own page. A review's page is a
`<webview>`, another process, whose Send goes to main by itself, and the
terminal's comments are the window's. So the page asks for them:

- **Every Send in the page asks the window first** (`rv-want-lead`,
  `askLead`). The window answers at once, with the terminal's waiting
  comments while the terminal is beside the page and nothing otherwise;
  the page puts them before the review's pointer in the one message
  (`rv-send-to-agent` takes a `lead`, as `md-add-threads` does) and says how
  it went. Gone, the window takes them off the terminal; refused (a dialog
  cancelled, the store refusing the words), they wait. With no answer in
  half a second the Send goes without them, and they wait.
- **A Send outside the page asks the page to send** (`rv-send-all`,
  `sendWaiting`), every time, since words may be in its composer that no
  count has. The page says at once whether it sends; nothing to send, or no
  word from it in a second and a half (a page loading again), and the
  terminal's comments go by themselves. Otherwise the page sends as above:
  an open edit of the commit message first, as its Enter would (the
  editor's `send`), or the words in an open composer, or the threads no Send
  has taken.
- **The terminal's composer says "Send all (n)" with the page's unsent
  counted**, as with a document's, and since 2026-12-27 the page's own
  Sends count the terminal's, a review's as a document's (`rv-beside`).
- **A press on the page sets the terminal's open comment aside**, as a
  press on a document does. The press is the page's process's and never
  reaches the window as one: what reaches it is the composer losing the
  keyboard to the page's element, and that is taken as the press.

Costs and what is not built. A Send waits a round trip between the two
processes before it goes. The count is not shown on the band's page, as a
document's is not on its two pages. A web page that is not a review has no
such view. The band's page under a band at full height keeps the terminal
at the columns' width, which is the dock's rule for a terminal out of
sight. Run on macOS only; nothing here was run on Windows or Linux.

Tests: `test/e2e/review-column.mjs` (the review opened from a document's
three columns with no change of the terminal's size, the page in one
column, the keyboard and Esc, the outline, the bar's count and its steps;
the bar's Send, a Send in the page, Enter in the terminal's composer and
the bar's Send with an open edit of the commit message, each read off the
terminal with the terminal's comment before the review's pointer; a press
on the page setting the terminal's comment aside; the band's page and back
with the page never loaded again, out to the terminal and back),
`test/review-commit-edit.test.js` (a Send from outside the editor),
`test/terminal-dock.test.js` (a page given as a number, two views in turn),
`src/tools/review_test.py` (the groups and the narrow rules).

## Esc beside a review, state by state (2026-12-08)

Asked to make Esc in a review the same as in a document, and to look at it
whole: Esc in a dialog, with a selection, with nothing open. Each state was
pressed in the real app before anything was changed. A document's rule is
the ladder: Esc closes the innermost thing that is open, and with nothing
left it is the view's, which goes back one view (the three columns leave
for the terminal alone, the two pages roll up). The review broke it in
four places:

- **Esc in the page with nothing open did nothing.** The page is another
  process's, and its keys never reach the window, where the band's Esc
  listens. The bar's button out is named with Esc all the same.
- **Esc in the composer of a comment on the terminal closed the comment
  and the view with it.** The band's Esc listens on the window's capture
  and only stood back for the terminal itself.
- **Esc in the window's search bar, the terminal's, did the same.**
- **Cmd+F in the terminal beside the page opened the page's find bar**,
  where beside a document it searches the terminal.

**The page hands Esc to the viewer when nothing of its own takes it**
(`bindEscape` in the review's overlay, 'rv-escape' in `src/web-viewer.js`).
It listens last, on the page's window, and leaves alone an Esc already used:
a composer's (comment-ui cancels it), an edit of the commit message's (it
reverts), the symbol scan's (it clears). An armed commit block now lets go
on Esc as well, as an armed passage does in a document. Then the page's own:
the outline over the page closes, then a selection goes with its button to
comment. Only then does the page tell the viewer, which closes its find bar
if that is open and otherwise rolls the band up, which leaves the three
columns for the terminal alone. They come back as they were.

**What the terminal has open is the terminal's** (`terminalsKey`): its
composer and the search bar take their Esc and Cmd+F, as beside a document
(`handleDocumentKeydown` skips the same). An open find bar of the page is
still closed by Esc in the terminal, without taking the keyboard from it,
as an open search beside a document is.

**A press on the bar gives the page its keyboard back.** The press itself
leaves it where it was, but the window takes the keyboard from the page's
process just after the press, and left there an Esc meant for the outline
just opened would have been the window's and closed the view. It is given
back after that, unless the button put it somewhere else or ended the view.

Not changed: Esc in the terminal itself is the CLI's, and a modal over the
view (the viewer selector) takes its own Esc and gives the page its keyboard
back. A bar button reached by Tab is the window's, and Esc there leaves the
view, as on a document's bar.

Tests: `test/e2e/review-column.mjs` (Esc in each state: the outline, a
selection, a composer in the page, the page's find bar from the page and
from the terminal, the terminal's search, a comment on the terminal, the
viewer selector, nothing open in the three columns and on the band's page,
each back as it was), `test/review-commit-edit.test.js` (an armed block on
Esc).

## A thread's state is whose move it is (2026-12-08)

Superseded the next day: a thread is sent or answered, with no status
("A thread is sent or answered", below).

The kit had `open` (the agent blocked on the user), `block` (the command
that set it), a thread sent and not yet answered (no status), and a
question asked in the terminal (`open` with `via`). The user asked
whether they could be one thing. They are now four states named by whose
move it is, and the words "open" and "blocked" are gone from the kit and
the app:

- **Unsent**: the user's words no Send has taken. AgentTerm's alone; the
  agent never sees one.
- **Sent**: the agent's move. No status, the user's word last; derived,
  never written.
- **Asked**: the user's move. `{"status": "asked"}` in the journal,
  written by `journal.py ask THREAD`, which takes no text: the question
  is always in the terminal, under the thread's reference (the user's
  call: the agent asks only there, never in the thread).
- **Resolved**: done, as before.

`via` is now only for something shown in the terminal with nothing asked
(`reply … --terminal`, `resolve … --terminal`). The bar counts asked
threads once, as "needs you", wherever the question is; "asked in the
terminal" is no longer a count of its own. The kit's tools are
`md/threads.py` and `code/threads.py` (they were `open-threads.py`; since
2026-12-12 they are one `threads.py` at the kit's root) and print each
thread's state by these names. Review decisions waiting on a
confirm stay apart: they are the document's and the review's content, not
threads (the user's call).

**Reviews ask in the terminal too** (the user's call): the terminal is
beside a review in the three columns as it is beside a document, and one
rule for both surfaces keeps one `ask`. So a review's Send numbers each
thread it hands over, as a document's does (`rv-send-to-agent` in
`src/main.js`), with the same counter, and records it at the review's
link, `review://<package>`, which is what opens it (`reviewRefDoc`; a
store read puts records back as a document's does). The card has the
row, "Asked in the terminal" or "Shown in the terminal", which marks the
reference in the terminal (`rv-reveal-ref` to the host, which says when
the passage is gone). A reference pressed in the terminal opens the
review if it is not the one up, brings the band back if it was rolled
up, and shows the card in the three columns: opened from its fold, in the
middle of the page and pulsed, with the keyboard left in the terminal
(`showThread` in `src/web-viewer.js`, `rv-show-thread` to the page). The
three columns, the terminal beside the card, are since 2026-12-10, as a
document's are (the user: both ways lead to the combined view); until
then the card was shown in whichever view the reader had, the band's
page included, and from the band's page at full the row's press marked
a terminal the band covered (only a document rolled up for it). From the page the row now opens the three
columns on its card first (`rv-reveal-ref` carries the thread's id). Two
things had to give way for that: the band's show takes `keepKeyboard`
(`src/viewer-band.js`), and the reader's place, which a change of view
keeps for 1.5 s as the page takes its width (`KEEP_PLACE`), stands down
for a thread shown in that time, which the page then centres again as it
settles. The terminal section of the agent's guide moved from the
document runbook into the contract, written for both surfaces.

Older journals are not read for the old words: a thread an agent set
`open` on before the rename shows as sent until the agent asks again (no
support for older code, the user's rule).

Open, from the user, to settle when it comes up:

- **A long answer in the terminal** is something shown, not asked, and
  the agent's turn may go on past it. The user's suggestion: treat it as
  an ask, the agent ending its turn there, and the user saying continue.
  That fits these states as they are (the thread would be asked).
- **New threads sent while a question waits** (settled 2026-12-08). The
  Send goes to the prompt as any Send does, and the agent's turn on them
  is a new turn; holding it would leave the agent idle on work it could
  do. The question stays asked, counted, with its row leading to it, and
  the contract's hand-back names the questions still waiting by reference
  ("Still waiting on you: anchor:9"), since the question itself has
  scrolled up.

Tests: `test/agent-journal.test.js` (the ask, with no words),
`test/markdown-column-view.test.js` and `test/markdown-terminal-thread.test.js`
(one count, the row after a reply's words). In the app,
`test/e2e/review-terminal-thread.mjs` sends a review comment for real and
reads its number and its record at the review's link, writes the agent's
ask, reads the card's row and the bar's count, goes from the row to the
reference and from the reference to the card with the view up, with the
terminal alone and with the review closed, and reads what is said when
the passage is gone.

## The terminal's sides rest while the reader reads (2026-12-08)

The user found the two sides of terminal around the document or the
review distracting: two blocks of text nearly the page's size, at full
contrast, competing with it. They now rest: their ink grey and faint on
the frame's own ground (`src/terminal-dock.js`). The scrollback's is at
0.14, about 1.25:1 against the ground, a texture, since it is history and
nothing new comes there; the terminal's at 0.22, about 1.45:1, readable
when looked at, since output moves there and a prompt the app is not told
of shows there. The first level, 0.4 for both (about 2.1:1), was still too
much for the user once tried. The terminal's line repeated under the
scrollback's sheet keeps the terminal's level.

They wake together, since they read as one text, in 140 ms, and rest in
650 ms, so a glance back does not flash. What wakes them:

- the pointer over either side, after 150 ms, until 1 s after it has left
  both, but not one held in a press that began elsewhere: a drag selecting
  in the page that runs over a side is reading the page (2026-12-10,
  `review-comments-design.md`, "A drag let go of past the page's edge");
- the keyboard in the terminal, or in a comment on it;
- a reference marked in the terminal from a thread's row, while the mark
  lasts;
- a search in the terminal from the view, while it is open.

What the agent writes under a thread's reference lights only the rows after
it ("A thread is sent or answered", below). It replaced the agent's ask
waking both sides whole at its turn's end.

`wake(reason)` and `rest(reason)` on the dock hold the reasons; a side
notes them in `data-called-by`.

Tests: `test/terminal-dock.test.js` (waking for a reason, both sides, until
every reason rests).

## A thread is sent or answered; the terminal lights from a reference (2026-12-09)

The user's call: the agent follows a thread up until the user is satisfied,
so a status saying so adds nothing, and an `asked` status left a long talk
in the terminal untracked. A thread has no status now (agent-threads'
`contract.md`):

- **Sent**: the user's last sent word is the newest. The agent's move.
- **Answered**: the agent's reply came after it (`threadIsAnswered`,
  `src/agent-journal.js`). The agent replies as soon as it is ready, before
  its change or after it (see "A reply comes when it is ready", below).

An unsent word, a review draft with no `turn`, counts for neither.
`journal.py` lost `ask` and `resolve`; `reply THREAD --terminal` with no
text is a reply whose matter is in the terminal. The merge ignores an old
`status` (no support for older journals, the user's rule).

In the app: a document folds an answered thread into its block's history
as resolved ones were (the line's tail is the agent's latest reply, or "in
the terminal" for a reply with no words of its own), and a review folds it
as before; a review card holding words still to send stays open, since a
decision's confirm can join an answered thread. The bar counts only what a
Send would take and what waits to be confirmed: "needs you" is gone, as is
the amber card, the asked cell's corner, and the "explaining" card a reply
used to stand in before its status.

**The terminal lights from a reference.** The agent starts what it says
about a thread in the terminal with the reference alone on a line, its own
paragraph, and replies in the thread with `--terminal`. Beside a document or
a review, the rows after that line are at full contrast and the rest stays
faint (`src/ref-line-watch.js` finds the line, `src/ref-line-light.js`
keeps which one the light starts after, and `light` in
`src/terminal-dock.js` draws it; the watch came out of the light on
2026-12-11, for a reply that waits on the same line, below). The reference itself stays faint (the
user's call: it carries nothing to read). The light goes when the reader is
back in the page: a press or a key there, on the window for a document,
`rv-input` from a review's page; a wheel is reading and leaves it. It is
held across views, since it is the terminal's.

- **Finding the line.** After each write, a scan of the screen above the
  cursor and everything since the last scan; the cursor's own row is not
  read until it is left, since a CLI may still be drawing it. A row holding
  only the reference counts, with a leading CLI mark (Claude Code's ⏺) and
  code ticks or emphasis around it; one inside a sentence does not
  (`threadRefLine`, `src/thread-ref.js`). A marker holds the row as the
  output scrolls, and goes when the row is cleared or drawn over with
  something else, which a CLI's live area does. A floor at the cursor's
  row, set at the start and at every clear, keeps what was written before
  from lighting again. The light starts after the first such line since the
  reader was last in the page.
- **Drawing it.** A side holding rows after the line is lit: its body
  takes the awake look, and a veil of the terminal's own ground, at
  `1 - ink` over the rows up to the line, makes them exactly as faint as a
  resting side (a veil at that opacity over the ink at full is the ink at
  `ink` over the ground). The veil lies over the drawn rows and the
  terminal's own alike. The line carried under the scrollback is lit when
  its row is. Into and out of the light at once: a veil fading at a pace
  of its own would show the old rows bright for the length of the fade.

Not checked yet: how Claude Code draws a reply line holding only the
reference (the ⏺, an indent, or the reference joined to the next line when
the agent leaves out the blank line around it).

Tests: `test/ref-line-light.test.js` (the line, the floor, the cursor's row,
a long write, a row drawn over, trimming), `test/terminal-dock.test.js`
(lit by side, the veil, a row gone), `test/agent-journal.test.js` (sent and
answered). In the app, `test/e2e/md-terminal-thread.mjs` and
`test/e2e/review-terminal-thread.mjs` print the agent's reference line with
the reader in the page and read the light start after it, a wheel leave it
and a press put it out.

## A reply comes when it is ready (2026-12-09)

The user's call, on the agent-threads review: the agent's words are best
shown as they come, so it replies as soon as it knows what it is changing
and why, rather than last. A reply can then land before its change, and
three things answer for that:

- **An answer stands until the next Send.** An answer in the latest round
  that the reader has not read keeps its card until their next Send, then
  folds into its block's history (`answerIsFresh`), as a review's answers
  do (`answeredUnread`, `web-viewer-preload.js`). Unread: the agent's latest
  reply carries the store's current turn, and either a Send from this
  window moved the turn past where it stood at the window's first read of
  the document, or the reply was written after that read, while the reader
  was there (a reply to a correction typed in the terminal, or to a Send
  from before a relaunch). An answer already there at the first read
  starts folded. The first read's turn and time are kept per document
  across closing and reopening it (`sessionBase`); a review's are main's
  (`reviewSendState`, `sessionStart`), since its page is a webview in its
  own process that reloads on every re-render. A fold by hand is
  remembered until the thread is sent again.
- **A suggested edit keeps its marks until its change lands.** An edit
  answered in the round under way stays marked while the agent is at work
  (`isUnconsumedEditThread`, with `agentWorking` from the window's
  chrome-state `isWorking`); the change replaces the marks as it lands,
  since they no longer fit the block, and no box goes over a block written
  after the send (`editLandedIn`). A write elsewhere leaves them. An edit
  the agent declines clears when its turn ends (`agentWorkingChanged`). A
  false end of turn, from typing during one, clears the marks early; only
  how the page looks is affected.
- **The agent checks the round before handing back.** `threads.py --round`
  lists the threads the latest send handed over, answered ones included,
  so a round cut short between a reply and its change is caught.

The viewer still comes up when the last reply lands, which can now be a
moment before the last change; the change then lands in view.

**No reminder.** Remind agent is gone from both viewers, with its IPC. The
user's reasoning: the agent follows a thread up by itself, and after an
interrupt a comment on the thread sends it again.

**One question at a time** is the agent's (agent-threads' `contract.md`):
it asks the one question to settle now and holds the rest, giving each held
thread a reply that says a question comes in the terminal, so no thread is
left sent. The app needs nothing for it: one question is one lit passage.

## A thread on one of several like blocks stays with its own (2026-12-10)

A document can say one line several times. The case that showed it: a
working doc with "Answer: waiting." under each of three questions. A
whole-block comment was anchored by the block's text and its heading, and
`resolveThreadTarget` took the shortest block holding the text, the first
on a tie; the heading was read only once the text was gone from the page.
So every thread made on any of the three was drawn under the first, and an
answer written under the third question was shown under the first, away
from where the user wrote it.

- **The heading comes first.** Of the blocks an anchor's words fit, those
  under its heading are taken when there are any (`threadAnchorFits`). The
  heading is the nearest heading block above, compared as its source line
  has it, which is what a send stores, or as the page reads, which an
  agent's repoint may give.
- **Under one heading, the anchor counts.** A new anchor field,
  `occurrence`, says which of the like blocks the thread is on, counted
  from 1 at the top. The send takes it from the same list the placement
  reads (`withOccurrence`), for a comment, a quote and an edit alike, and
  only where the list holds more than one, so most anchors carry none. A
  count past the last has the first, as an anchor with none has: an
  agent's repoint keeps the fields it does not give, and a thread moved to
  text said once still carries its old count.
- **A block is measured as the document has it.** The closest fit is the
  shortest block, and one with words waiting in it (a sent or pending
  edit) used to read longer than its like, which would have put the edit's
  own thread under another block. `blockReadingLength` leaves those words
  out. An edit on one of several like lines needs this most: the count is
  what tells the agent which line to change.

The field is in agent-threads' `contract.md` (Anchors); `journal.py`
writes it (`--occurrence N`) and `threads.py` prints it. Images are
still found by `src` alone, the first that has it. The review page places
its own threads and is unchanged. `test/e2e/md-repeated-block-thread.mjs`.

## A reply that leads to the terminal waits for its passage (2026-12-11)

The agent writes a `--terminal` reply while it works, and says the rest in
its closing message. The thread's row showed at once, and a press on it in
between was told the reference "is not in the terminal's output", the words
for output that is gone. The user met it on 2026-12-10: the journal had the
reply some 43 seconds before the terminal had the message's first line.

Two rules for the agent's order were written into agent-threads' contract
and withdrawn: everything printed first and the reply after, then the reply
last and the print at once. The user did not want them (2026-12-11): they
take away from when the agent may reply. The design is theirs. The agent
replies whenever it decides to use the terminal. The row says "Coming in
the terminal" and leads nowhere until the thread's reference is printed,
and is "In the terminal" from then. One watch on the terminal keeps what it
has seen, in place of a poll. The contract says nothing about the order. A
sentence saying the order is the agent's was written and taken out at the
user's ask the same day: with no order to keep, the agent has nothing to
weigh. What changed there is tense, "talk" and "say" where the contract and
`journal.py` had "talked" and "said", as if the passage came first.

**The watch** (`ref-line-watch.js`). What found the row to light the
terminal from is now the window's one watch on its terminal, and the light
(`ref-line-light.js`) reads it, with its floor. The watch keeps each row
that holds a reference alone under a marker, with the thread's number and
when the row was first read, and answers when a number's row last reached
the terminal. A row trimmed out of the scrollback keeps its time: it was
printed. A row drawn again with something else gives its time back: it was
a line the CLI was still writing, read as a reference before the rest of
its sentence came. Short of that a number's time only moves forward.

It counts nothing. A count of a thread's prints against a count of its
replies was looked at and left: a terminal drawn again prints every old
reference again, and one whose history was compacted away has fewer than
the journal has replies, so a count is wrong in both directions.

**The rule** (`agent-journal.js`, `passageToCome`), one for a document's
row (`buildViaTerminal`) and a review's (`paintVia`, from what the window
sends its page: `rv-passages`). The passage is to come when the reply was
written in the agent's work under way, and the thread's reference has not
reached the terminal since the user sent what the reply answers.

- **Its own number.** Another thread sent or answered meanwhile changes
  nothing for this one. The store's turn, which every send moves on, is not
  asked. (The press's "not yet" words of 2026-12-10 went by the turn, and a
  second send would have ended them; they are gone with the press.)
- **Since the user's word.** A reference printed before it belongs to an
  earlier reply on the thread. The word is the first the user sent since
  the agent last spoke there, so one added while the agent worked does not
  move it.
- **In the work under way.** Once the agent stops, nothing more is coming:
  the row is "In the terminal", and a press says the reference is not in
  the terminal's output. A reply from before the next work began is not
  waited for again.

Each row is read off those facts whenever one of them changes (the journal's
poll, the watch, the agent starting or stopping), and is not switched by
events. So it is the same whichever of the journal and the terminal is read
first, and whichever of the reply and the print the agent did first. For
one reply the facts only move one way: the reference's time forward, and
the work under way to its end.

**Whose clocks.** The user's word is stamped by main at the send and the
reference's arrival by the window when the row is read: one clock, the
app's. The reply's own time is the agent's (`journal.py`), which under WSL
can differ from the app's. It is asked one thing, whether the reply is
from the work under way; read wrong, the row is the plain one of before,
not a passage shown as there.

**At work.** `isWorking` calls the window idle while the user types, so
that their echo does not show as work. That drops in the middle of the
agent's turn whenever the user types a word to it, as this user does. The
row goes by the same predicate with the typing left out (`main.js`,
`computeIsAtWork`; `isAtWork` in the chrome state).

**Held output.** While the terminal's output is held for a comment on it, a
reference printed meanwhile has not reached the terminal. The row waits,
which is what the screen shows, and has its way when the output is let go.

Limits, each on the side of the plain row early or "Coming" until the agent
stops, none of a wrong thread:

- A terminal drawn again from the top while a reply waits (a CLI on a
  resize) prints the thread's earlier passage again, and the row takes it
  for the new one.
- The agent's output still for five seconds in the middle of its turn (a
  permission prompt) reads as a stop. The reply is then from before the
  work under way, and the row is the plain one.
- A reference the agent does not print alone on a line never arrives: the
  row says "Coming" until the agent stops.
- Two windows on one document each go by their own terminal.

Still left out: the row drawn by the app from the reference line, with no
`--terminal` from the agent. A resumed session prints its old reference
lines again, and a thread's state must not change because the terminal was
drawn again.

Tests: `test/ref-line-light.test.js` (the watch's arrivals with the light),
`test/agent-journal.test.js` (the rule), `test/markdown-terminal-thread.test.js`
(a document's row), `test/e2e/md-terminal-passage-coming.mjs` (the real
app: a second thread sent meanwhile, an earlier passage on the thread, the
agent stopping) and `test/e2e/review-terminal-thread.mjs` (a review's row).
Not run on Windows, and with no CLI but a shell standing in for one.

## Every way in is the three columns, and a bar is pressed (2026-12-11)

The views were reached by a mix of rules. A page opened on its two pages
until the reader had once chosen the three columns, after which that
choice was kept for the window's life; a click on the band's bar went to
the next size and the modifier to the other one left, so the same press
meant three things by where the bar was; and the three columns had a
button out to the terminal that the two pages, since 2026-12-10, did not.
The user gave three rules instead: the three columns are primary, so
every switch goes to them, closing an image or a table included; a click
on the lower bar, off its buttons, always hides the page for the terminal
alone, so no button back to the terminal is needed; and a Cmd-click
(Ctrl-click on Windows) is always the two columns at full, or from there
the split. Later the same day the user turned the third rule round, once
the first two were in the app: the three columns keep their button to the
two columns, so a modifier-click that went to them at full was the same
thing twice. The modifier is the split, and on the split it is the two
columns at full ("The modifier is the split first", below).

**The three columns are the first view** (`firstView`, `state.layout` in
`src/markdown-viewer.js`; `reviewLayout` in `src/web-viewer.js`). A page
opened from the terminal, the band shown again by its handle or the chord,
the agent's content bringing it out of a roll-up, a table or an image
closed, a thread's reference pressed: each lands in them. This replaces
"The view is the reader's until they change it" ("The column leaves for
the terminal"): there is no choice kept across roll-ups and documents.

**The two pages are the reader's while they are up.** They are reached by
hand only (the modifier, the size chord, the columns' button to them), and
they last until the band next rolls up or closes (`leftPages`). A page
opened over them opens on them, and the agent's writes leave them where
they are. The reason is the split: it is picked to watch the agent beside
the terminal, and the agent's next handoff opens a page, which would throw
the reader out of the view they had just asked for (the band already kept
the split under a page opened over it). A jump to a line from the terminal
is for the three columns whatever is up (`view: 'column'`), as before, and
so are a table and an image when they close. What passed the reader's
choice of view from one viewer to the other (`inColumns`, `readerInColumns`)
is gone: there is nothing to pass.

**A bar is pressed the same way under every view** (`onBarClick` in
`src/viewer-band.js`; `bindViewBar` in `src/full-view.js`). Off its
buttons, a click leaves for the terminal alone and a modifier-click for
the split, the two pages over the terminal; at the split the modifier is
the two pages at full, and at full the split again. The bars are the
band's (the two pages and the split), the full views' (the three columns
and a table alone, a document's and a review's) and an expanded image's
toolbar. Under the pointer each lightens and says both presses at its
right end, a beat after the pointer arrives. The rolled-up handle has
nothing to roll up: a click
on it is the reveal, the three columns, and the modifier the split (the
hook is told a reveal is for the page, `onShow({ pages })`). Until now a
click at the split went to full and the modifier rolled up, and the full
views' bars took no press; the handle's modifier opened the split then
too.

**The modifier is the split first** (`toggleFullSize` in
`src/viewer-band.js`; `pagesSplit`). For some hours it was the two pages
at full, and the split from there. The three columns' bar has a button to
the two pages at full, so under the view a page opens in, the button and
the modifier did one thing, and the split, the one view with no button
anywhere, was two presses away. Now the modifier is the split from every
bar and from the handle, and pressed on the split it is the two pages at
full: the split and the full pages are the band's two sizes, and the
modifier goes between them. Checked in the app at each stop (the handle,
the split, the two pages, the three columns, a table alone, an expanded
image): no bar has a button and a press that land in the same place.

**The three columns have no button out.** It went to the terminal alone,
which the bar itself now does, as on the two pages. A table alone keeps
its button back to the three columns, which a press on the bar does not
do. Esc is as it was.

**The size chord is the modifier** (`toggleFullSize` in each viewer):
from the three columns, a table or an image it is the split, and from
there the two pages at full and back. Inside a full view it was ignored.

**A press on a view's bar is a step of the band's** (`band.stepped`): the
rest of a habitual double click, which would land on the terminal that
has just taken the window, is swallowed as after a press on the band's
own bar.

**What the agent wrote is found in the three columns.** They are where
the band now comes up out of a roll-up, so what the agent's content lands
on has to be found there, and two things were not. A changed cell of a
table: the column brought a block to the middle of the screen and a cell
is not one, so it stayed where it was; now the cell's row comes to the
middle (`centreInColumn`), since the table may be taller than the screen.
A review's reply or new line: the page scrolled to what pulses and was
then given the columns' width, which moved it away; now what pulses is
brought to the middle again at each size the page passes through, as a
thread's card shown from the terminal is (`LAND_ON_PULSE` in
`src/web-viewer.js`), and the place kept across the change of width gives
way to it.

**A roll-up by hand still holds.** A press on a view's bar is the band's
`hide`, as the columns' button out was: the agent's content leaves the
band rolled up until the user acts on the terminal, and then brings it
back. In the three columns the terminal is beside the page and a key in it
rolls nothing up, so the press on the bar is how they are left.

**Where a view takes the screen, the first view is the pages.** A page
with no preload (a test harness) sends the window full screen for a view
(`viewsFillWindow`), and nothing takes the screen unasked: there a
document opens on its pages and the three columns are the reader's view
once asked for, as before this change. The unit tests run there, so they
open on the pages as they did; `test/markdown-column-view.test.js` turns
the flag on for the first view.

Tried first, the same day, and left: the terminal view ending in the bar
the other views have, the rolled-up handle moved to the window's bottom
edge with a bare bar there when no page is open. It cost the terminal the
bar's height at all times, and the user did not like it on sight.

Not taken: the pages given up on any open (the split would not survive
the agent's handoff, above); a plain click on the handle bringing back the
view last left (the reader would have to remember which that was).

Costs.

- A press that misses a button on the three columns' bar rolls the
  document up. Nothing is lost by it, and the handle brings it back where
  it was; the two pages' bar has had the same since 2026-12-10.
- The two pages at full are two presses of the modifier from the three
  columns. Their button there is one.
- In the app's own end-to-end tests, a test of the two pages now asks for
  them after it opens its document (`showPages` in
  `test/e2e/view-switch.mjs`).

Tests: `test/viewer-band.test.js` (the bar's two presses at each size, the
handle's, the hint, a reveal for the page, `pagesFull`, `pagesSplit`,
`stepped`) and
`test/markdown-column-view.test.js` (the views' bar and its hint, no
button out, the first view where a view fills the window, the pages
lasting while up, the size chord from the three columns). In the app:
`test/e2e/md-column-view.mjs` (a document opens in the three columns; the
bar's hint and both presses), `test/e2e/md-image-column.mjs` (an expanded
image's bar), `test/e2e/review-column.mjs` (a review's), and the tests of
the band's moves, which now leave the three columns by the bar and land
in them: `viewer-auto-moves`, `viewer-away`, `viewer-land-on-change`,
`review-land-on-change`, `md-table-change-cells`.

## A sent edit takes comments, and a message says what it was begun before (2026-12-12)

The user, 2026-12-12: once an edit is sent, its block takes no edit until
the agent answers, and a comment should still go there; and the agent,
reading a comment written while it worked, took it as an answer to a reply
the user had not yet seen, and decided wrongly.

- **A sealed block takes comments only.** A click there already armed it
  for a comment (a gap included). A selection on it was armed as an
  editable one: the bar offered `other keys edit`, punctuation went to the
  editor and was refused with a toast, and the card offered To edit. Now a
  selection on what takes comments only (`commentsOnlyReason`: a block or
  cell whose sent edit awaits the agent, or an image block) is armed as a
  clicked block is: every character typed comments, the bar says `type to
  comment`, the card has no To edit, and ⌫ or Delete gives the toast.
- **A message carries the threads on its block whose reply was not seen
  when it was begun** (`unseen_replies` on the message, agent-threads
  `format.md`; `threads.py` prints it beside the message). The user's
  rule: comments and edits alike, and only the threads on the same block
  (in a table, the same cell, or the whole table's). A thread counts when
  it has been sent and nothing the agent said after its last send had been
  shown when the message was begun, or something has been shown since; a
  thread sent after the message was begun counts too, since its answer
  cannot have been seen. "After" is the merge's order, the one
  `threadIsAnswered` reads. "Shown" is when the viewer first held the
  agent's message (`createReplyShownClock`, noted as each store is
  adopted), and "begun" is when the comment card, the edit or the reply
  composer first opened for this draft (`startedAt`, kept on queued
  comments, pending edits and reply drafts, and carried across To edit and
  To comment). Both are this window's clock; the agent's `ts` is never
  compared with them, so a skewed clock under WSL cannot move a thread
  across the line. The rule is `unseen-replies.js`, shared with the review
  page; the viewer puts the list on the message (`unseenRepliesOn`), and
  main keeps the ids the store holds (`unseenRepliesField`).
- **No rule for the agent.** The guide states the field as a fact and the
  tool prints it as one; what the agent makes of it is its own reading
  (the user, 2026-12-11, on rules that order the agent's work).

Costs. A draft begun before a reply and finished after reading it is
still stamped: the start is all the viewer knows. The poll reads the store
only while the viewer is open, so a reply that came while it was closed is
shown, and counted, when it opens again. A review stamps the same way
(review-comments-design.md, "A review's message says what it was begun
before").

Tests: `test/unseen-replies.test.js` (the rule),
`test/markdown-unseen-replies.test.js` (comments, a cell, a reply and an
edit, against a polled store), `test/markdown-editing.test.js` (a
selection on a sealed block), `test/e2e/md-unseen-replies.mjs` (a sealed
paragraph's comment and the store file, in the app).

## The caret shows over a code span (2026-12-13)

The user, 2026-12-13: while editing, the caret sometimes disappears
altogether.

- **Chromium paints a block caret under inline backgrounds.** A random
  drive of the editor in the app (clicks on gaps, on words and after a
  block's end, typing, ⌫ and Delete, the arrows, Shift+Enter, undo),
  checked against the window's pixels after each step, lost the caret only
  where the block sat on a character inside a code span: a click on a
  space in `npm run build`, or the caret resting there after ⌫ or ←. The
  code's grey is opaque and painted over the block. A bar there shows
  (Chromium paints it over the backgrounds), and so does a block under a
  translucent background, a strike's pink, tinted.
- **There the block is drawn.** `markGapCaret` finds the character the
  block covers; where an inline box around it, inside its line's block,
  has a background, the native caret hides and the block's `::after` is
  drawn over that character at its measured place and size
  (`.md-gap-caret-drawn`), multiplied so the character shows through, and
  blinking as the end caret does. A strike's pink counts as a background
  too, so the caret there is its own amber. The review's editor shares
  `markGapCaret` and has the rule too: its code spans are opaque as well
  (`--code-bg`).
- **A joined strike comes back whole.** Taking back a strike joined from
  several (`joinStrikes` keeps a text node for each word and space) threw
  half way: each text node was lifted from the strike it was in when the
  take-back began, and the first lift had moved the rest into a strike of
  their own. The same drive found it. Each node is now lifted from the mark
  around it at that moment.

Costs. The drawn block's place is measured when it is shown: a reflow
while it waits, the window resized under it, leaves it where the
character was until the next key or click, as the cell's end caret
already does.

Tests: `test/edit-marks.test.js` (the joined strike; where the block is
drawn and where it is not, on stubbed boxes), `test/e2e/md-code-caret.mjs`
(the caret's pixels over a code span, and the native block on a plain
space), `test/e2e/review-code-caret.mjs` (the caret's pixels over the code
span of a review's markdown card).

## Unsent work is a draft in the store (2026-12-13)

The band holds one viewer at a time. A review opened while a document had
work waiting (a click on its link, the selector, a thread's reference)
closed the document's viewer, and its teardown dropped the queued
comments, edits and reply drafts, and a comment still being typed, without
a word. Opening another document did the same through `resetForNextDoc`,
the same document opened again on one of its lines too, and so did ✕.
Only a followed link was held back, with a toast to send or discard first.
A review lost a comment still being typed the same way the other round: a
document opened beside it closes it, and its page goes before anything
rests the comment, which only a click inside the page does.

The work is kept now, and nothing is blocked. A first cut kept a
document's work in memory, by its path, for the window's life, on the
belief that a document's store could not hold drafts. It can: a user
message without `turn` is a draft on either surface (agent-threads
`format.md`), and `threads.py`, which the document's runbook has the agent
read the store through, leaves drafts out. So a document's unsent work
went where a review's already was.

- **A draft in the store.** What is clicked away from, or rested by a
  change of view (`settleForViewChange`), is written to the document's
  store at once: a queued comment or a resting edit as a thread with
  nothing sent (an edit as its `[Edit]` envelope, its note a second
  message), a reply's words as the unsent end of its thread. Reopened and
  rested again, a draft is rewritten in place; discarded, it leaves the
  store. Send gives each its final words (the page as it reads now), pastes
  the pointer, and only then stamps the turn, as a review's Send does, so a
  pointer that fails to go leaves drafts unsent rather than claiming a send
  (main.js `md-add-threads`; it used to stamp first). The store's rules for
  both surfaces are one module, `src/thread-drafts.js`: add, revise and
  take back a draft, set a reply draft, stamp a send, the sent view and the
  drafts of a store, and `applyDrafts`, the write a document's viewer makes
  (`md-sync-drafts`). The review's handlers (`rv-add-thread`,
  `rv-update-thread`, `rv-send-to-agent`) use the same functions.
- **The page keeps its records, the store is the truth.** A review's page
  draws its drafts from the store each write returns. This page keeps its
  own records (queued comments with their seats, edit overlays with their
  exact marks, reply drafts), because its resting paths are synchronous (a
  change of view, a refresh carrying a mark) and its refresh rules work on
  them; each record names its thread. Writes go in order, one at a time,
  each reading a record's thread id when it runs, so a record is never
  added twice. Whenever the page is at rest (nothing open, no write on its
  way) it compares its records with the store's drafts, after each write
  and each poll, and draws them again from the store when they differ
  (`reconcileDrafts`): another window's drafts on the document, a draft
  taken back there, a record tied to the wrong thread. Only a read no write
  crossed is compared: one begun before a write ended can lack the draft it
  wrote. A record the store does not hold yet is never drawn over: after a
  write that failed it is written again at each poll, and the failure is
  said once until a write goes through. A draft that went to the agent
  after the page read it (a Send crossing the write) is passed over, as its
  words went with it.
- **Drafts draw again where they were.** When a document opens, its store
  is read with it and its drafts drawn on it (`restoreDrafts`), in this
  window or after the app is launched again: a comment as its queued mark,
  on the words it quotes; an edit as its marks, rebuilt from its envelope
  on a block that still reads as the edit's old words, in a table on its
  cell; a reply as the draft in its card. The next write gives each back as
  it was read (the test checks that). A draft whose text the document no longer holds (the agent rewrote it
  meanwhile) is shown under the block that took its place, with what it
  says, what it was on, and Discard, and Send all sends it as it stands.
  Opened again, the page has no earlier copy of the file to tell which
  block took the place, as a refresh does (`findReplacementAnchor`), so the
  draft's own words say it (`rewriteSeatOf`): the block holding most of
  them, each word weighed by how few blocks have it, in the draft's section
  first. A block holding less than half the weight takes nothing, and the
  draft waits at the document's end. Plain overlap was tried first and
  seated a rewritten block's comment under a neighbour that shared its
  common words.
  A queued comment carried by a refresh while the document is up writes
  its new anchor to its draft, so the store follows the mark.
- **The holds are as they were.** While the document stays open, an edit
  resting on a block still holds the agent's change until Send, and a
  queued comment with nowhere to sit still holds it
  (md-live-updates-design.md): the text being worked on does not move
  under the user. Only a document opened again shows a draft against text
  the agent changed meanwhile, as above. Letting resting edits ride the
  agent's writes while the document stays open (that doc's stage 5) was
  proposed and declined: the user keeps the hold there (2026-12-13).
- **A followed link is not held back.** It was held back only because the
  switch dropped the work.
- **A review rests what is open before its page goes** (`restPage`,
  web-viewer.js): closed, or replaced by another page or by the same review
  opened again, which reloads it. The host asks the page (`rv-rest`), the
  page rests its open composer or edit as a click away does and answers
  once the store's write is back (`rv-rested`), and the page goes then, or
  after a second without an answer. A page still loading has nothing open.

Costs. The document's `.agent-threads/` store is created at the first
click-away rather than the first Send. A selection that runs across blocks
anchors by a quote no one block holds, so after a reopen it waits at the
end rather than on its words. Two windows on one document share its
drafts, and the later write wins. A navigation away from a review waits for
the page's answer, a few milliseconds.

Tests: `test/thread-drafts.test.js` (the store's rules),
`test/markdown-store-drafts.test.js` (the real viewer against a store kept
by those rules: close, another document and the same one opened again; a
draft revised and discarded; one from an earlier run; drafts on rewritten
text; Send stamping all; a queued draft following its block; another
window's drafts; a failed write; a read a write crossed; a cell's edit and
a quote round-tripped; drafts on a reworded block under the rewrite),
`test/e2e/viewer-switch-keeps-work.mjs` (a document's comment being typed
as a review opens, a draft in the store, and there after a relaunch; a
review's comment being typed as the document or another review takes the
view). The e2e tests that stub the store's read stub its draft write too
(`md-sync-drafts`), so drafts stay on the page and nothing is written
beside their fixtures.

## What waits is the same in every bar (2026-12-27)

Asked for: some bars had Send and no Discard, the terminal's had both, and a
document or a review as pages had neither, nor a count.

**One piece** (`src/waiting-bar.js`): the count by kind ("2 comments · 1 edit ·
1 reply · 1 on the terminal"), whose press goes to the next one, then Send, To
prompt and Discard, each for all that is counted. Send is told apart by a blue
line and its words alone: the bar is there for as long as something waits, and a
filled green button in it drew the eye all that time. A composer keeps its filled
one, where sending is what comes next.

**A Send takes everything that waits in the session, wherever it is pressed**:
what is on the terminal, on web pages, and in the one document or review that is
open, on screen or rolled up. So each bar counts all of it, and names what is not
on the screen it is in:

| On screen | The bar | Says |
|---|---|---|
| A document or a review, as pages or with the terminal in its view | that view's | "2 comments · 1 on the terminal · 1 on a web page" |
| The terminal alone, a view rolled up or none open | a row at the terminal's top (`src/terminal-row.js`) | "1 comment · 2 in notes.md" |
| Chrome's panel | a row at the panel's top | the same, of the view open in the window |

It is one message. A view with something of its own to send sends it, with what it
asks the window for of the rest (`takeForView` in `src/renderer.js`); with nothing
in a view, the terminal's comments send themselves. What waits in another document
than the one open stays with that one, in its store.

Before, the terminal had a bar of its own that floated over its text, so that
with pages open there were two, each with its Send; and going from one view to
another changed what a Send took.

**A decision of a review counts once it is confirmed**, and is then as a comment
is: a Send takes it and a Discard takes it back. One still to be confirmed is
plain on the page, and is not counted.

**The terminal's row covers whole rows**, from the title bar down, so no line
is cut through, and the text does not move. In the title bar itself, tried
first, it shortened the title, which is there to stay as it is. While it has
only "Output paused" to say, it stands aside for a passage being picked or
written about in the rows it would cover, when that is in sight.

**A rolled-up view's bar is in the very same place**, and the two are one:
that bar takes the row's place and height and lies between the row's ground
and its buttons. A press beside the buttons brings the document back, its
flash for news is seen through the row, what it says under the pointer is at the left
end and its ✕ at the right.

- **Discard asks when more than one would go**, by turning into "Discard all
  3?" for five seconds: most of it is off screen. The second press of a double
  click is no answer, and what waits changing takes the question back. An open
  composer's words go too, and are in that number.
- **What the agent has is never taken back.** Of a thread it has, only words
  no Send has covered go (`discardUnsent`, `src/thread-drafts.js`), and a
  review's card offers that for a follow-up. What an earlier session was sent
  can be sent again, and with only that waiting Discard is off.
- **A review says kinds, not "unsent"**, as a document does. The kinds give
  way to "4 waiting" when they would take more than a third of the bar.
- **The count's press goes to all of it.** From pages at full, which cover the
  terminal, it takes them up to the split for a comment on the terminal; from the
  terminal's row or the panel it shows the document or the review, and from a view
  it goes to Chrome while the terminal is there.
- **Nothing is sent by a press that was not on Send.** The count can come under a
  pointer that is there already, as when "Output paused" in Chrome's panel goes: a
  press that began elsewhere, or is the second of a double click, is no press of its
  buttons
  (`meant` in `src/waiting-bar.js`). A press leaves the keyboard where it is, or the
  next Enter would send.
- **It is one group**: an amber frame with a dot. It comes and goes whole, and the
  bar's own buttons, which stay, are outside it. A grey frame was tried in the app
  beside this one: it looked like the bar's own buttons, most of all in the split's
  bar.
- **In a composer Discard is first**, as it was everywhere but in a review.

**That output is held is not in the bar.** "Output paused — Esc, right-click or
click here to resume" (`src/paused-pill.js`) is the terminal's alone to say, seldom
and for a moment, so it is a pill at the top of the terminal, in the middle, wherever
the terminal is. For some hours it was in the bar of the document or review on
screen, far from what it is about and beside what waits.

- **It covers no part of a line.** With the terminal alone, or under a document, it
  is in the terminal's row, before the comments when they are there too; beside the
  column, in the strip over the terminal; in Chrome's panel, in a row of its own under
  the count's. With pages at full the terminal is out of sight, and so is this.
- **All of it is the button, and it says every way back**, but for the right-click
  where there is no room. A comment is made easy to start, so output is held by
  accident often enough that the way back has to be seen. While the reader is in a
  document beside the terminal Esc is the document's, and it says only the click.
- **A click on it sets the comment being written aside**, as one anywhere outside the
  composer does, and so does a right-click on the terminal's text, which then types
  nothing. Otherwise a right-click types the word under it, or what is picked out,
  in Chrome's panel as in the window (`src/right-click.js`).

Tests: `test/waiting-bar.test.js` (the piece, and which rows it covers),
`test/thread-drafts.test.js`
(what can be taken back), `test/e2e/waiting-bar.mjs` (every bar in the app,
with the store on disk), `test/e2e/send-all.mjs` (one Send from each place for
what waits in all), `test/e2e/chrome-panel-surface.mjs` (the panel's, with the pill and the right-click
there), `test/e2e/md-column-terminal-comment.mjs` (the pill beside the column),
`test/right-click.test.js` and `test/e2e/terminal-right-click.mjs`.

## Open questions

- A highlight on the terminal that outlives its words. A comment set
  aside keeps its highlight on the cells it was made on; at home the
  output is held for as long as it waits, so the cells cannot change.
  Beside a document the output is let go once the reader is back in the
  document ("The terminal is commented on from the column"), and a CLI
  that redraws those rows then leaves the highlight on other words. The
  comment itself carries the words as they were selected. Hiding a
  highlight whose cells no longer read as selected is not built.
- Default wording of the instruction template (tune against real agent behavior).

Resolved by the freeze-source inversion: rendered→source caret mapping and hunk
grouping no longer exist — markup edits in place on the rendered text, and there
are no line-diff hunks.
