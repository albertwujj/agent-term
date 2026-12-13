# Review comments — design

Inline commenting on a generated `review` page, reviewed in agent-term's
embedded web viewer, with comments flowing back to the agent and the agent
replying inline. Co-designed; this is the shared reference.

> **Scope of this doc:** the **host-side** reference — design rationale plus what
> agent-term's viewer *parses* and writes. The **normative, consumer-facing
> contract** (what a generator must emit / an agent must honor, with no access to
> this repo) lives with the generator, in `review`'s `PROTOCOL.md`. The host
> defines the format; the generator distribution publishes it. Keep the two in
> sync via the shared `version` / `FORMAT_VERSION` stamp.

## Principle

- **Diff HTML is static.** `review.py` regenerates it only when the *code*
  changes.
- **Comments are a separate JSON store**, rendered as a **live overlay** by the
  viewer (anchored via the `data-*` attributes the generator emits). Adding /
  replying / reading never regenerates the diff — it just rewrites the store.
- **The store is the single source of truth**, shared by the user (via the
  viewer) and the agent (via the filesystem). That is what makes the round-trip
  and inline agent replies work.

## Three actors, each doing only what it's good at

| Actor | Job |
|---|---|
| **`review.py`** (generator) | Emit anchoring markup. At regen, **deterministically re-anchor** every comment against the new diff and stamp `anchor_status` + updated `line` into the store. |
| **viewer** (agent-term `web-viewer.js`) | Render threads at the stamped `line`/`status` (dumb render — no matching). Compose / reply / resolve → write the store. Re-read on focus to show agent updates. |
| **agent** (LLM) | Read the store; address `open` threads (edit code, repoint the anchor on lines it changes); after regen, handle remaining `anchor_status:"lost"` (repoint or resolve); reply + set status. Runbook: `produce-review-pages.md`. |

Deterministic line bookkeeping (drift) → generator. Judgment (a rewritten /
deleted line) → agent. Placement → viewer. No actor does work it's bad at.

## Comment store — `<slug>-comments.json`

Lives **next to the generated page**, and the page lives **inside `.git`**:

```
<git-common-dir>/review/<branch>/<branch>.html
<git-common-dir>/review/<branch>/<branch>-comments.json
```

Why under `.git` (`git rev-parse --git-common-dir`):

- **Untracked by nature** — nothing in `.git` is tracked, so it needs no
  `.gitignore` entry (the project's is team-owned; we don't touch it).
- **Per-branch** — the `<branch>/` subfolder keeps reviews from colliding when
  several agents review different branches at once.
- **Common dir, not per-worktree** — shared across linked worktrees, so a review
  survives the worktree being removed, and is durable against `git clean -fdx`
  (which only nukes the working tree).

The page is a regenerable build artifact; the `-comments.json` is durable review
state. The viewer is **location-agnostic** — it just derives the comments path
from the page's `file://` URL (`*.html → *-comments.json`); only `review.py`
encodes the path convention. `--out` overrides it for ad-hoc pages.

```jsonc
{
  "slug": "add-rate-limiter",
  "threads": [
    {
      "id": "c1",
      "anchor": {
        "path": "src/limiter.py",   // repo-relative, == data-path
        "side": "new",              // old | new  (== data-side)
        "line": 42,                 // line number (== data-line); a hint
        "snippet": "if tokens <= 0:" // the line's text — the real anchor
      },
      "anchor_status": "ok",        // ok | moved | lost  (stamped by generator)
      "status": "open",             // open | read | answered | resolved
      "messages": [
        { "author": "user",  "ts": 1719500000, "body": "Why ceil not round?" },
        { "author": "agent", "ts": 1719500300, "body": "round() biased low; ceil keeps it >= the limit." }
      ]
    }
  ]
}
```

`snippet` is the anchor; `line` is only a hint to disambiguate. The snippet is
the diff cell's `textContent` at capture time.

## Status lifecycle

```
open ──(agent ingests)──> read ──(agent replies/edits)──> answered ──(user OK)──> resolved
  ▲                                                            │
  └──────────────── user posts a follow-up ───────────────────┘
```

- **open** — awaiting the agent.
- **read** — agent has ingested it ("already read by agent").
- **answered** — agent replied and/or changed code.
- **resolved** — closed.
- A user follow-up on a read/answered thread flips it back to **open**.

## Anchoring & re-anchoring

`data-path` (file `<section>`), `data-side` + `data-line` (each diff cell) are
emitted by the generator. The snippet = the cell text.

On regen the generator re-anchors each comment by matching its `snippet`:

- **`ok`** — same line.
- **`moved`** + new `line` — found elsewhere (drift). Auto-fixed; nobody intervenes.
- **`lost`** — snippet no longer in the diff. This is the agent's worklist:
  repoint (if it knows where the concept went) or resolve (target gone).

The viewer renders `ok`/`moved` at the line; `lost` floats to the file header
("code changed") with the agent's reply. The agent never has to scan — `lost`
flags are surfaced to it.

## Round-trip

1. Review in the viewer → click a line's `+` (or select prose) → compose →
   viewer writes a thread (`open`) to the store.
2. Click **Send to agent** (or just prompt) → viewer PTYs a short *pointer*
   naming the store's WSL/POSIX path and the open-thread count — "please
   address." (Rich data stays in the file; the terminal only gets a pointer.)
3. Agent reads the store, marks `read`, edits code where warranted, repoints
   anchors on lines it changes, appends replies, sets `answered`, re-runs
   `review.py` (which re-stamps anchor health for everything else).
4. Viewer re-reads the store on focus → replies + status appear inline; if the
   code changed it reloads the static diff and renders at the new stamped lines.
5. User reads replies, follows up (reopens) or resolves. Loop.

## UX

- **Gutter marker** on commented lines, coloured by status; reply count.
- **Click marker / select line** → thread expands inline below the row (diff
  stays put): messages with author + relative time + status badge, a reply box,
  Resolve. Reuses the markdown viewer's comment-card styling + batch send.

## Build phases

1. **Track A — anchoring markup** in `review.py`
   (`data-path/side/line` + `<body data-review="<slug>">`). **Done.**
2. **Store + IPC + read-only overlay** — viewer reads the store and renders
   existing threads inline. Proves anchoring. **Done.**
3. **Compose + send** — select→comment, write store, PTY pointer. **Done.**
4. **Replies + status + re-anchor stamping** — generator stamps `anchor_status`;
   agent writes replies/status; viewer shows badges + reply box; follow-up
   reopens; runbook in `produce-review-pages.md`. **Done.**

## Implementation map

- **Overlay** (render + compose/reply/resolve + floating *Send to agent*) lives
  in the **webview preload** `src/web-viewer-preload.js` — it runs inside the
  guest page and talks to main directly (`ipcRenderer.invoke`), so the page can
  do IPC that injected-from-host code can't. Self-contained (requires only
  `electron`), no-op on non-review pages.
- **Writes** — main is the **sole writer**: `rv-add-thread` / `rv-add-message` /
  `rv-set-status` do an id-keyed read-modify-write (per-path lock), `rv-send-to-
  agent` PTYs the pointer. The host (`web-viewer.js`) only sets the preload and
  pings `rv-refresh` on focus. Since 2026-12-13 the draft rules under these
  handlers (add, revise, take back, stamp a send) are `src/thread-drafts.js`,
  shared with a document's drafts (md-editing-design.md, "Unsent work is a
  draft in the store").
- **Re-anchoring** — `review.py reanchor_comments()` re-stamps every thread's
  `anchor_status` (and `line` for `moved`) against the new diff on each regen,
  touching anchors only (never message bodies / status).

## Commit-message direct editing (2026-08-07)

The md viewer's "edit is a comment" model, on the review page's commit-message
blocks (`.commit-subject`, `.commit-body p`). The commit section is a frozen
render regenerated from git, so the frozen-document suggestion model applies
with no write-back path at all: the user strikes/inserts in place, the marks
ship as a thread, the agent amends the commit and the regen shows the result.

- **Gestures are md's first-key dispatch, scoped to the commit blocks.** A
  click arms the block and holds a caret; letters keep the comment
  path (a whole-block quote comment, seeded); every other unmodified key opens
  the strike-in-place session with the keystroke applied. A selection inside
  one block routes edit keys the same way (⌫ strikes the selection; a
  non-letter printable types over it). While editing: Esc reverts, Enter
  commits + sends, Shift+Enter breaks the line, ⌘Z steps back, and clicking
  away commits without sending — the review composer's own rule, so edits and
  comments share one boundary (store-commit on click-away; the md viewer's
  in-memory batch has no equivalent here because the guest reloads wholesale).
- **Data is an ordinary thread.** Region anchor on `(commit message)`
  (snippet = the block's original text, `wholeBlock`, heading "Commit
  message"); first message `[Edit]…[/Edit]` with `<del>`/`<ins>` over the
  rendered text; optional note as a second user message (`rv-add-thread`
  grew the md store's note rule). The agent-facing semantics are the shared
  ones in `agent-threads/md/user-intent.md`; the review runbook adds the
  commit-message specifics (amend, re-wrap, re-scope).
- **Rendering**: an unresolved edit thread re-strikes its block in place
  (pending = amber/rose while un-sent, slate once covered by a send — the
  sent tint), with its card beneath carrying the note/replies and eliding
  the redundant diff. When the block no longer matches (the agent amended;
  anchor `lost`), the card carries the del/ins diff itself.
- **A pending edit revisits in place** (2026-08-08): while the thread is
  wholly the user's (open, un-sent, every message user-authored) the block
  stays a live edit surface — clicking back in re-enters the session with
  the marks kept and the note seeded, and click-away/Send **updates** the
  thread (`rv-update-edit-thread`, same guard as discard) rather than adding
  one. Click-away commits silently, so an accidental click must not cost a
  discard-and-retype. Dissolving every mark in a revisit is the discard.
  Esc restores the decorated resting state. Sent or agent-touched edits
  stay sealed — md's sealed-block rule — and take comments only, as a
  document's do (2026-12-12): a click anywhere on one, a gap included, arms
  it, every character typed comments (over a selection, the quote comment
  takes punctuation too), ⌫ or Delete gives the toast, and the quote
  composer offers no To edit (`sealedReason` in `review-commit-edit.js`).
  Before, a click on one armed nothing, so it took no comment but a
  selection's.
- **Undo of a committed edit** is `rv-discard-thread`, allowed only while the
  thread is wholly the user's (open, every message user-authored); after that
  a follow-up is the vehicle, like any thread. In-session, ⌘Z steps back per
  action on the session's own stack (native undo is blocked — it can't see
  the marks), with caret restore in the block's raw text space.
- **Two-column note**: the commit body is CSS multicol, so the edit's
  composer strip and the thread cards are `column-span:all` (the
  `.rv-quote-thread` precedent) — controls are block-level things, not
  column content.
- **Shared code**: the mark engine + `[Edit]` envelope moved to
  `src/edit-marks.js` (the md viewer re-imports it); the session/dispatch
  lives in `src/review-commit-edit.js`, electron-free and bundled into the
  preload, with IO injected by `web-viewer-preload.js` (comment-ui pattern —
  shared after the second real use proved the shape).


## Commit message: the md viewer's click rules (2026-11-25)

The commit blocks follow the md viewer's "Click, caret and highlight" rules
(`md-editing-design.md`), sharing the gap test and gap words from
`edit-marks.js`: a click on a word arms the block for a comment (the comment
yellow, no caret), and any character typed then opens a comment on the whole
block; a click on the space between two words, or after the last one, opens
the editor with a block caret there, and a word typed there gets its own
space; a click on a reopenable edit's marks reopens it at the click; the
editor has no wash and an amber caret. Revert on the strip discards a
reopened edit's thread (Esc still backs out of the session). The quote
composer carries To edit when its quote is a selection inside one commit
block, and the edit strip carries To comment, which hands its words to the
quote composer.

A drag keeps its press point (`keepDragAnchor`, 2026-11-26): in the review's
`<webview>`, Chromium could lose a drag's starting point when the press
landed at a sub-pixel position other than a whole or half pixel (Windows
display scaling makes those; Retina's half pixels did not), re-placing a
collapsed caret under the pointer on every move so the drag selected
nothing. The host window never had it, and blocking every page handler
left it as it was. Once the pointer has moved, a selection Chromium
collapsed is extended from the press point again; Chromium's own drag and
autoscroll otherwise run untouched. `test/e2e/review-drag-select.mjs`
drags from fractional positions through the host window.

A selection in the review snaps to whole words on mouseup (`word-snap.js`,
the md viewer's rule), before the quote reads it: in prose and the commit
message the spaces at its ends fall away, and on a code or diff line, each
line snapped on its own, they stay (2026-11-28; before, code and diffs kept
exact ends). Editing the commit message follows the md
viewer (`md-editing-design.md`, "The page's words go whole; your own text
is ordinary text"): the same engine calls, wired in
`review-commit-edit.js`.

A letter typed over a selection inside a commit block now reaches the page's
quote comment, which quotes the selection. The controller's capture-phase
dispatch used to take it first and open a comment on the whole block,
dropping the selection.

## Context blocks: `:::code` (2026-08-20)

A package directive that embeds a slice of a file as it stands at the range
tip, with no diff: code the change depends on or copies, which the diff cannot
show because it did not change. `src/tools/review.py` renders it; the viewer needed
two small fixes.

- **The geometry is the diff's.** The block is a grid of `50% | 48px + rest`;
  the split table is `48px + rest | 48px + rest`, so both code columns come
  out at `W/2 − 48` and code is one width page-wide. The code is unchanged, so
  the old side would only repeat it: that column carries the paragraphs the
  agent wrote right before the directive (sticky inside the block), and the
  code takes the new side's column. Code right because new is right in every
  diff, and the block then reads why, then what. Without a preceding paragraph
  the left column is the blank of a new-file diff. (A first cut put a prose
  pane beside the whole page and let context code run full width; two code
  widths read worse, and this replaced it.)
- **Headings render above the cards** (`.sec-head`: a prose-region without
  card chrome, so the quote affordance survives). The prose run before a
  `:::code` splits at its last heading; the text after it becomes the block's
  text column.
- **The pill is computed, never asserted.** `unchanged` when no line of the
  slice is in the diff; otherwise amber `N lines changed`, with added lines
  tinted as in a diff and a renderer note. A context block cannot hide a
  change.
- **Anchors are diff anchors.** Cells carry `data-side="new"` + `data-line`;
  the store schema is unchanged; the re-anchor index includes the slice's
  lines. The viewer now searches every section of a path for a code anchor
  (the first match used to win, so a comment on a second block of the same
  file floated to the first block's header) and spans compose/thread rows by
  the table's own column count (2 here, 4 in a diff).
- Range required; tip version only; markdown files render as source; only
  tinted lines pulse on a re-render; `● uncommitted` as on a diff; errors
  render inline (no range, no file at the tip, start past the end; an end past
  the end clips with a note).
- Class names avoid `ctx`, review.py's class for unchanged diff cells: the
  block is `.cv`, `.cv-text`, `.cv-code`, `.cv-tag`, and `.toc-cv` in the
  outline.

## Moved lines in `:::code` (2026-10-13)

The guide tells the agent to leave out code that only moved, and to show a
move that changes logic with `:::code`, the explanation beside the code. A
move's lines are all additions in the diff, so `:::code` used to flag them as
changed and raise a directive error.

- **Git decides what moved, not the agent.** `review.py` runs the range's diff
  once more with `--color-moved=blocks --color-moved-ws=allow-indentation-change`
  and reads git's marks back from colours it assigns. Git marks a line moved only
  inside a block of at least 20 letters and digits whose text was removed
  elsewhere in the range, across files, with the whole block shifted in
  indentation at most. A lone `}`, a copy whose original stays, and an edited
  line all stay additions, so an error falls on the flagged side. Trusting the
  agent instead would mean either keeping the misleading tint or no longer
  tinting changes.
- **Moved lines are not changes.** They take their own tint and a pill, `moved
  from a.py L6-14`, located by matching the moved-out lines' text. They add
  nothing to the `N lines changed` count or the directive error; the rest of
  the slice keeps the rule above.
- **Ranged `:::diff` fixes, found on the way.** A range now takes the deletions
  an added first line replaces (an edited first line read as a pure addition),
  and a range spanning hunks gives each later part its hunk header (the parts
  used to run together with the line numbers jumping).

## Code is commented by line; a selection there is for copy (2026-10-13)

A code selection quotes nothing (only prose and the commit message are
quote-commentable), so in code it is a plain copy, and the `+` clears any
standing selection before it opens the line composer. That selection used to
leave the `+` dead: the gutter is `user-select:none`, so pressing it kept the
selection, and its click bailed on any selection, a prose one included.

A split row is old gutter, old code, new gutter, new code, so a drag down the
new column took in the old lines between. The page (`review.py`, so a plain
browser too) has the press on a code cell pick its side, and the other side's
code is unselectable until the next press: a drag copies one side's lines.
The terminal's copy (`smart-copy.js`, which undoes CLI wraps and gutters) and
the md viewer's ⧉ copy (md blocks and source) have nothing to apply here.

Selection as a second code-comment gesture was weighed and left out:

- **The anchor holds one line.** A code anchor is `path` + `side` + `line` +
  that line's text, which `review.py` re-anchors by exact line match. Quoting
  part of a line, or several lines, needs a range or quote field that the
  generator, `protocol.md` and the agent runbooks would all have to honor.
- **Nothing to share with md.** The md viewer's selection model resolves
  `data-md-anchor-id` blocks and source lines in the host renderer, against its
  own store; the review's quote path already reuses the shared `comment-ui`
  pieces, and diff cells fit neither model.

## Ranged `:::diff` on markdown (2026-11-02)

A range on a markdown file used to render the whole file and raise a directive
error. It now shows the blocks that changed and touch the range. An unchanged
block never shows, even inside the range, and a block the range only partly
covers shows whole. Every `:::diff` now requires an explicit range, for markdown
and source files alike. Missing ranges surface a directive error and embed no
file content, so the agent must choose the passage each review point concerns.
The standalone legacy generator still shows all changed blocks.

- **Rendered blocks, not source lines.** Rendering a slice of lines can cut a
  block in half and loses link definitions held elsewhere in the file. Both sides
  are parsed whole, each block is rendered from its tokens, and the HTML decides
  what changed. A reflow that renders the same is not a change, and a range with
  no rendered change is a directive error, as a range with no changed lines is
  for code.
- **A block is a top-level block or a list item.** Without the split, an edit to
  a long list brings in the whole list, and the docs here have bullet lists of
  nearly 40 lines. Nested lists, tables and quotes stay whole; a table row needs
  its header to read.
- **Changed blocks pair by shared words.** An edit to one of several adjacent
  blocks has to stay with that block's old version, or a range on one of them
  shows the others as deleted. Pairs must share half their words and the same
  element; anything else reads as one block removed and another added.
- **A removal at the edge of a range shows.** A removed block has no new-side
  lines, so it counts when the gap it left reaches the range. A hidden deletion
  costs more than an extra one.
- **Source deletions use their deletion point.** A deletion belongs to the next
  surviving or added line, or the gap after the last surviving line. A fully
  deleted file is reviewed with `L1-1`, so requiring ranges still permits a
  review of removals.
- **Each run is its own `.md-render`, under a band in the hunk header's colours.**
  The band names the section, since the unchanged heading no longer shows, and
  past the first run marks the skipped text. Separate roots keep `nearestHeading`
  from naming a heading from an earlier run in a comment's anchor.

## A `:::diff` range that cuts a statement (2026-12-01)

A package showed a new method with `L584-593`, one line short: the range ended
on the first line of a two-line `return (…,` and the second line was nowhere in
the review. The page gave no sign of it, and the user found it by reading the
fragment. Such a block now carries a pill, `ends mid-statement` or `starts
mid-statement`, and raises a directive error that names the line left out.

- **It is not the coverage check.** That one flagged every changed line no
  directive showed, and was dropped because a review shows highlights. This one
  flags a block that shows part of a statement, when the rest is a changed line
  no `:::diff` of the file shows. Changed code past a whole statement stays the
  agent's to leave out, and a statement split across two blocks is whole.
- **The rule reads brackets and indentation, so it needs no grammar.** The end
  of a range cuts when a parenthesis, bracket, string or block comment opened
  inside the range is still open, or when the next line is indented under the
  last one: a continuation line, or the body of an `if` or `def` shown without
  it. The start cuts when the changed lines hidden right above leave one of
  those open.
- **Measured on the packages on disk.** Of 291 source blocks in 45 packages,
  about 150 range edges fall inside a run of changed lines. Some 120 of those
  sit on a blank line, between two functions of new code, and most of the rest
  follow a whole statement. The rule flags 7 blocks, each of them a fragment: a
  call without its arguments, an `if` without its body, a docstring without its
  closing quotes.

Weighed and left out:

- **Any edge inside a run of changed lines.** It is the coverage check again:
  nearly every block of a new file would raise it.
- **A start under a header that is left out.** A few statements from the middle
  of a body, without the `if` or `def` above them, are a common highlight; 19
  blocks in the same packages start right under a changed line they leave out,
  a header or the statement before.
- **Braces.** A block or a literal cut between two of its entries shows whole
  statements, and the indentation rule already catches a header shown alone. A
  closing brace left out goes unflagged; no surveyed package had one.

## Wrapped code rows hang under the line's text (2026-12-03)

A code column is half the page, about 110 characters in a 2000px window, and a
repository that allows 120-character lines fills it. A ten-line comment written
to that limit wrapped on eight of its lines, and each left a few words that
restarted at the cell's left edge, twelve columns left of the `#` above them.
Code cells are `pre-wrap`, so every later row of a wrapped line started there.

Each code cell now carries `--hang`, the column its line's text starts at
(`wrap_hang`), and the cell's `text-indent: … hanging` starts the later rows
there.

- **Code hangs under its first character, a comment under its text.** That is
  past the marker (`#`, `//`, the `*` of a block comment) and a list bullet. The
  marker column then holds one marker per source line, and the wrapped rest of
  `# 1. …` lands where the hand-wrapped `#    …` lines below it already sit.
- **Never past the middle of the column.** The indent is the smaller of
  `--hang` and 50%, so a line indented 48 columns in a 50-column cell keeps half
  the cell to wrap in.
- **Only a style attribute changes.** A cell's text and markup are as before, so
  the anchor snippet, selection and copy are too. A browser without `hanging`
  drops the declaration and wraps as before; Electron 43 (Chromium 150) has it.

Weighed and left out:

- **A negative `text-indent` with matching left padding**, the older way to
  hang. Tab stops count from the cell's content edge, which the padding moves,
  so a line indented with tabs drew its first row in the wrong place whenever
  the hang was not a multiple of the tab size: `\t\t// …` with a hang of 19
  started 36px to the left.
- **No wrapping, with a scrollbar per side.** A long line would be read by
  scrolling, and the two sides of a row would scroll apart.
- **Asking for narrower comments.** The width that fits depends on the window,
  and the lines are within their repository's limit. Gerrit wraps the same
  lines at its own 100 columns and restarts them at the edge.

## A narrow page is one column (2026-12-08)

A review is read in AgentTerm's three columns now, the page between the
terminal's two (`src/web-column-view.js`; the view is recorded in
[md-editing-design.md](md-editing-design.md), "A review in the three
columns"). The page is then about 700 pixels wide, where a side-by-side diff
has some fifty characters a side and the outline takes three hundred pixels
of the seven. So under 900 pixels the page lays itself out in one column, by
its own stylesheet (`TEMPLATE`, the last block): the same rule that already
hid the outline there. Nothing tells the page which view it is in, so a
window made narrow reads the same way.

- **A change's old lines are over its new ones**, as a unified diff has them,
  and an unchanged line is written once, under its new number. One gutter of
  numbers: a removed line has its old number, every other line its new one,
  and the colour says which.
- **It is the same table.** `render_split` groups the rows in `tbody`
  elements: each change is one (`chg`), with each of its rows saying where it
  is in the change (`--o`), and what lies between two changes is another. Side
  by side the groups show nothing. In one column a group is a grid of two
  columns (number, code), a row's cells are laid in it one under the other,
  and a change's cells are put in order by side and then by row (`order`).
  The cells, their `data-side` and `data-line`, and their text are what they
  were, so anchors, re-anchoring, selection and `--check` are unchanged, and
  the layout follows the window's width with nothing rendered again.
- **A thread and a composer stay under their line.** The overlay inserts them
  as a row after the line's row. In one column that row would sort before
  every line of its change, so it carries the line's side and the row's `--o`
  (`insertAfterRvRows`), and is ordered with its line.
- **A context block is its text over its code**, the text no longer sticky.
- **The outline opens over the page** from its button, and goes at the next
  press. The button is at the page's head and scrolls away with it: fixed, it
  lay over the words at the page's left edge all the way down. The three
  columns have the outline in their own bar.

Weighed and left out:

- **Each row's old cell over its new cell**, which needs no groups. A
  paragraph rewritten as five lines then reads as five pairs of a red line and
  a green one, and most reviews here are of prose, where lines are reflowed.
- **A second, unified table beside each split one**, shown by width. Every
  line would be in the page twice, and the overlay finds a thread's line by
  its side and number.
- **Rendering again for the view.** A second or two, a page loaded again and
  the reader's place lost, at each change of view.

`src/tools/review_test.py` reads the groups and the rules;
`test/e2e/review-column.mjs` reads the page in both layouts: the order of the
lines and the threads down the column, and the same page side by side again.

## A review's clicks are a document's (2026-12-09)

The user asked for one click model: the commit message the md viewer's in
editing, selecting and commenting, and the rest of the review the same
selecting with nothing to edit. The commit message already had the click,
caret and edit rules (2026-11-25); what differed was a few gestures, all
in the page's script (`web-viewer-preload.js`), with no change to the
review's data.

- **A click arms what a comment is about.** In the prose a click on a word
  arms its block (paragraph, heading, list item, quote, block of code or
  table cell; `bindArming`), in the comment yellow, and a character typed
  opens a comment on the whole block: the whole-block quote a selection
  of it makes, so the store sees what the paragraph double-click used to
  make. Nothing in the prose is edited, so a gap arms the block too, as on
  a document's sealed block. On code a click arms the line and its number,
  and a character typed opens the line's comment seeded with it, as the
  number's click opens it empty; the code anchor holds one line, so the
  line is the code's block. Space and the arrows keep scrolling; Esc lets
  go of the armed block before anything else.
- **A double click is the word, a triple click the sentence**, in the prose
  and the commit message (`sentence-selection.js`, the document's). The
  paragraph double-click was the review's stand-in for a click target the
  prose did not have; once a click arms the block it only took away the
  way to put a comment, a strike or a copy on one word. In code the
  browser's word and line stay. In an untouched gap edit of the commit
  message the second press ends the edit and selects the word itself
  (`selectWordAt`), since the edit's re-render took the node the browser's
  own selection would have used.
- **A link in the prose is text:** its plain click arms the block, and
  ⌘-click (Ctrl or Alt elsewhere) follows it, a web link in the browser and
  the rest in place, as a plain click took them before. The outline and the
  page's other links are unchanged.
- **The key guide is in the bar.** The floating "Type to comment" pill is
  gone. The page says what the next key does (`bindHint`, `rv-hint`) and
  the host shows it where a document's guide is, in the band's bar and in
  the three columns' bar, in the document's words: `type to comment`,
  `letters and digits comment · other keys edit` over a selection in the
  commit message, `typing edits · Esc reverts` while editing it, and the
  link's `⌘click follows`. An armed commit block used to say nothing. The
  guide's styles moved from the md viewer's stylesheet to the band's
  (`viewer-band.js`), since a review can open before any document has.

A code selection is still for copy (2026-10-13): commenting on it the
document's way needs a quote on the line anchor, in `review.py`, the
store and agent-threads' review runbook. Left until the rest is in use.
`test/e2e/review-click-model.mjs` drives each gesture.

**A drag let go of past the page's edge (2026-12-10).** The user found that
a selection in a review lit the terminal and that a key then did not
comment on it, as one does beside a document. A drag within the page
already armed its selection; the failing one ran past the column's edge
onto a side of the terminal, as a drag to a line's end or start does, and
was let go of there. Three things went wrong, and are mended:

- *The page did not hear the release.* The page is another process, and a
  press held in it and let go of over the window is the window's mouseup:
  the selection was left unsnapped, unarmed, and with no word in the bar.
  The page now says when it is pressed (`rv-press`) and the window tells
  it of the next release it hears (`rv-released`, `web-viewer.js`); the
  page dispatches that release on what was pressed (`bindPressRelay`), so
  every handler that waits on one runs as if the drag had ended in the
  page. A release the page heard itself leaves nothing held, so the
  window's word after it is ignored.
- *The side woke under the drag.* A side wakes for a pointer that moves
  over it; a drag passing over is reading the page. A side now wakes on a
  move with a button held only when the press began on it
  (`terminal-dock.js`, `point`). The window sees a review's drag over a
  side with its button held, as it does a document's, so one rule covers
  both. A document's drag lit the side too.
- *A release over a side's ground gave the terminal the keyboard*, beside
  a document: over the Scrollback side, or the Terminal side's air outside
  the terminal's own rows (a press on a side is a press on the terminal,
  `onSideUp`). It counts now only when the press began on that side.

The selection a key comments on wears the comment yellow in the prose and
the commit message, the document's `::selection` colour, where it was the
browser's blue with the quote's yellow under it. Code keeps the browser's,
its comments being on its lines. `test/e2e/column-drag-past-edge.mjs`
drives a drag past each edge beside a document and beside a review.

## A card's document is a link (2026-12-09)

The user asked for a card's markdown file and its line range to open the
document viewer, in the combined view, starting at or centred on the
range, as one link. The page makes the link (`bindDocLinks`, in
`web-viewer-preload.js`), not `review.py`: another host shows the same
page with its own idea of where a document opens. For a card whose path is
markdown, the `<code>` name and the `L<from>-<to>` pill are wrapped
together in one `a.rv-doc-link`. A card of the whole diff shows counts,
not lines, so its name alone links. A code card gets nothing: code opens
in the IDE from the terminal, and the review has no reason to differ.

- **Where it opens.** The page sends `rv-open-doc` with the card's path,
  which is relative to the repository. The renderer resolves it under the
  repository the package lives in (everything before `/.git/`, as
  `reviewRepoOf` in `main.js` does) and opens the document as a click on a
  path and line in the terminal does (`openReviewDoc`): the combined view,
  each block of the range marked, the span centred or, when it is taller
  than the screen, from its top (`md-editing-design.md`, "A click on a line
  in the terminal opens it"). The review gives the window to the document.
- **Not the reviewed version.** The lines are the commit's at the tip of
  the review's range, and the document is the file on disk. When the two
  differ, the document opens with a notice saying so and why, asked of main
  beside the open (`review-doc-state`): uncommitted changes to the file
  (`git diff HEAD`), later commits that changed it (`git diff <tip> HEAD`,
  the tip in HEAD's history), or a branch the tip is not on. The test is
  the file itself, `git diff <tip> -- <path>`, not the review's own
  out-of-date banner, which also counts the review's other files: a later
  commit that left this file alone leaves its lines where they were. The
  notice sits in the combined view's top row, where the terminal's sides
  have their names (`setNotice`, `.md-review-notice`), so it is on the
  screen when the column opens mid-document, which a banner at the top of
  the document would not be. It stays until it is dismissed or another
  document opens.
- **The way back.** A review opened again starts at its top, and the
  reader who left from a card would have to find it again. So the link
  sends the card and where its link was on the screen; the web viewer keeps
  them and, when that review is opened again, hands them to the page
  (`rv-return-to`), which puts the link back there (`bindReturnPlace`). A
  review opened again loads twice as a rule, the second time for its
  refresh, so each load in the first ten seconds is handed the card, and
  the page puts it there again as it settles, until the reader's own press,
  wheel or key (`rv-return-left`). The first cut handed it to the first
  load only, and the refresh's load lost it.
- **The look.** The name and the range take the link colour, and under the
  pointer each is underlined on its own, not the space between them or the
  name's padding.

`test/e2e/review-doc-link.mjs` drives the link, both landings, the way
back, and the notice for an uncommitted and a committed change.

## A review's message says what it was begun before (2026-12-12)

A review stamps its messages as a document does (md-editing-design.md, "A
sent edit takes comments, and a message says what it was begun before"),
by the same rule (`unseen-replies.js`): a comment, a commit-message edit,
a reply, a revised draft and a decision's confirm carry, as
`unseen_replies`, the threads on their block whose reply the reader had
not seen when they began it. agent-threads' `threads.py` prints it
beside the message.

- **The block.** On code it is the line: the anchor's path, side and line.
  In the prose and the commit message it is the block a thread is seated
  under (`seatedAt`), or for a commit-message edit the block it marks
  (`decoratedBlockFor`); a new comment's is where its quote will be seated
  (`findQuoteBlock`).
- **Shown.** The page notes the agent's words when it draws them
  (`render`). A store read while a composer is open is not drawn (`load`),
  so a reply that came then is not counted as shown until it is.
- **Begun.** When the line's composer, the quote's, the reply box, the
  draft's Edit box or the commit-message edit opened. To edit and To
  comment carry the time across.
- **Written at the draft, not the send.** A review keeps a draft in the
  store from click-away (`rv-add-thread`, `rv-add-message`), so the page
  puts the list on the message then; a send stamps only the turn. A draft
  revised keeps what it named and adds what the revision names
  (`revisedUnseen`): the words were begun at both times.

A sealed commit paragraph's toast now always says the edit is sent and
awaits the agent. The "has agent replies" line it chose for an amber
(needs Send) block was wrong: an edit any reply has touched is not drawn at
all, and the amber one was a sent edit from an earlier session.

`test/e2e/review-unseen-replies.mjs` drives a line's comment, a comment on
a sealed commit paragraph, a reply, and a comment after the answer shows.

## A markdown file's card is edited as a document is (2026-12-12)

The user asked which of the document's ways of editing a review's markdown
could take, given that a review shows the change in place and a document
shows only its latest text. What was taken: the editing itself, on a card's
blocks, by the commit message's controller. What was left: anything that
assumes the page shows one version of the text.

- **What edits.** A card's paragraph, heading, list item holding no blocks
  of its own, and block of code take everything the commit message takes:
  strike a word, insert at a gap, before punctuation or at the end,
  Shift+Enter, To edit and To comment, ⌘Z, a note, reopening an unsent
  edit, and a sent one taking comments only. `review-commit-edit.js` serves
  both (`EDIT_BLOCK_SEL`, `isEditableBlock`). Comments only: a table's
  cells, since cell editing is the document's (`markdown-viewer.js`); a
  block git removed whole, which has no text in the file; and the agent's
  prose, a note beside a `:::code` slice included, which has no file behind
  it. This reverses "nothing in the prose is edited" (2026-12-09) for a
  file's card: a click between two words there opens the editor. A click on
  a word still arms the block, by the page's own `bindArming`; the
  controller takes only a gap and the reader's own marks, and the page's
  arming gives way when it opens the editor (`onEditStart`).
- **The edit is over the file as it now reads.** The words git removed are
  not in the file, so no caret, strike, word step or offset may reach them.
  When an edit opens on a block, and while one rests on it, each `<del>`
  becomes an empty `span.rv-git-del` that draws its words from `data-text`
  (`inertDeletions`), struck and faded. Removing them would reflow the line
  under the click that opened the edit; leaving them as text would let the
  engine strike words the file no longer has. The controller's offsets skip
  them as well, so a spot found before they go inert is the same spot after.
  ⌫ over removed words alone strikes nothing and says to comment instead; a
  selection that reaches the file's words strikes only those.
- **Git's added words stay `<ins>`** with their fill, and striking one asks
  to drop it. The envelope unwraps them (`withoutGitMarks`), so in an
  `[Edit]` every `<del>` and `<ins>` is the reader's.
- **Two kinds of marks on one block.** The page's diff colours
  (`.md-render ins *`, `.md-render del *`) would paint the reader's marks as
  git's. The reader's mark rules are scoped to
  `:is(#commit, section.file .md-render)`, which outranks them: an insertion
  has no fill even inside a run git added, and a strike there is rose over
  the green. Git's removed words fade, so the reader's strikes stand out.
- **The anchor quotes the new text.** A whole-block region anchor: the
  card's file as path, the block's text without git's removed words as
  snippet, and the heading before it in its run. The generator judges a
  region anchor against the page's text and against it without `<del>` runs
  (`_page_texts`), and the page finds a quote's block by either
  (`findQuoteBlock`, `readsAs`). A quote comment still quotes what is shown,
  removed words and all.
- **Drawn back from the store in place.** A stored edit re-marks its block
  keeping the inline markup (`markSegmentsInPlace`): a strike is one `<del>`
  per text node it crosses, and an insertion goes to the side of a node
  boundary nearer the block, never inside a strike. The commit message
  keeps its plain-text rebuild. The md viewer's `decorateMergedIntoBlock`
  does the same job with its own rules for headings and cells, and stays
  where it is.
- **A selection crosses the change as offsets.** In jsdom a live Range
  ending in a sibling of a replaced `<del>` moved to the wrong place, so the
  selection an edit opens on is carried across `inertDeletions` as offsets
  in the file's text and rebuilt.
- **The agent's side.** `produce-review.md` in agent-threads ("Threads born
  from user edits") sends an `[Edit]` on a file's card to `user-intent.md`'s
  rules for a document, then has it committed with the agent's other edits.
- **What the agent changed pulses on reload.** `pulseDiffDelta` keys a code
  line by its text; a card has no lines, so it keys each block holding git's
  marks by its text as the file reads, computed before the store's edits mark
  the page. A block whose text is new since the last render pulses.

Not built: table cells take no edit. A double click on a word git replaced
takes both words, old and new, since git draws them against each other with
no space between; a comment's double click does the same.

`test/review-doc-edit.test.js` drives the controller on a card in jsdom;
`test/e2e/review-md-edit.mjs` drives a real review: the gap, the drawn
removed words, the sent envelope and anchor, the resting marks through a
regeneration, ⌫ on an added and on a removed word, and the pulse when the
agent changes the file.
`review_test.CardEditAnchors` pins the generator's verdict.
