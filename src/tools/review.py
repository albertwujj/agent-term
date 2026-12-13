#!/usr/bin/env python3
"""review - generate a self-contained HTML page to review a git diff.

Renders any git diff as a single offline HTML file: light GitHub-style
theme, side-by-side (split) view with old/new line numbers, offline syntax
highlighting (comments/docstrings/strings stand out from code), a collapsible
left index, and two-column prose for the commit message and explanatory notes.

Generic and repo-agnostic: it only depends on `git`. Per-file and per-hunk
explanations, ordering, and categories are supplied by an optional JSON
annotations file (see README.md for the schema). With no annotations it renders
every changed file in git order with no notes.

Usage:
    python review.py --out review.html                 # diff vs origin/develop -> working tree
    python review.py --base main --out review.html
    python review.py --range v1..v2 --out review.html
    python review.py --annotations notes.json --out review.html

This is a local review artifact generator; the HTML it writes is meant to be
opened in a browser, not committed.
"""
import argparse
import collections
import difflib
import html
import json
import os
import re
import subprocess
import sys
from pathlib import Path

HUNK_RE = re.compile(r"@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")
TOKEN_CLASS = {"com": "c-com", "str": "c-str", "kw": "c-kw", "num": "c-num", "dec": "c-dec", "fn": "c-fn"}
DEFAULT_STRIP_PREFIXES = ["%", "Change-Id:", "Signed-off-by:"]

CAT_PALETTE = [
    ("#fff8c5", "#7d4e00", "#f5e08a"),
    ("#ddf4ff", "#0550ae", "#b6e3ff"),
    ("#dafbe1", "#1a7f37", "#aceebb"),
    ("#fbefff", "#8250df", "#e7c7ff"),
    ("#ffefe8", "#bc4c00", "#ffc7a8"),
    ("#eef2ff", "#3538cd", "#c7d2fe"),
    ("#fff0f3", "#a40e26", "#ffc2cf"),
]

# ------------------------------- languages ------------------------------------
PY_KW = set(
    "False None True and as assert async await break class continue def del elif else except finally "
    "for from global if import in is lambda nonlocal not or pass raise return try while with yield "
    "match case".split())
C_KW = set(
    "abstract assert auto bool break byte case catch char class const continue default delete do double "
    "else enum extends false final finally float for func go goto if implements import int interface long "
    "namespace new null package private protected public return short static struct switch synchronized "
    "template this throw throws true try typedef typename union unsigned using var void volatile while "
    "let const function fn impl mut pub trait type match where".split())


class Lang:
    def __init__(self, line_comment, block, triple, string_quotes, keywords):
        self.line_comment = line_comment      # list of prefixes, e.g. ["#"]
        self.block = block                    # (open, close) or None
        self.triple = triple                  # python triple-quoted strings
        self.string_quotes = string_quotes    # e.g. "\"'"
        self.keywords = keywords


PY = Lang(["#"], None, True, "\"'", PY_KW)
SH = Lang(["#"], None, False, "\"'", set("if then else elif fi for while do done case esac function in select until".split()))
CLIKE = Lang(["//"], ("/*", "*/"), False, "\"'", C_KW)
GENERIC = Lang(["#"], None, False, "\"'", set())

EXT_LANG = {
    "py": PY, "pyi": PY,
    "sh": SH, "bash": SH, "zsh": SH,
    "c": CLIKE, "h": CLIKE, "cpp": CLIKE, "cc": CLIKE, "hpp": CLIKE, "cxx": CLIKE,
    "java": CLIKE, "js": CLIKE, "jsx": CLIKE, "ts": CLIKE, "tsx": CLIKE,
    "go": CLIKE, "rs": CLIKE, "scala": CLIKE, "kt": CLIKE, "groovy": CLIKE, "cs": CLIKE,
    "yaml": GENERIC, "yml": GENERIC, "toml": GENERIC, "ini": GENERIC, "cfg": GENERIC,
    "json": GENERIC, "md": GENERIC, "txt": GENERIC, "properties": GENERIC,
}


def lang_for(path):
    ext = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return EXT_LANG.get(ext, GENERIC)


# ------------------------------- git plumbing ---------------------------------
def make_git(repo):
    def git(*args):
        return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True).stdout
    return git


def repo_root():
    out = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    if out.returncode != 0:
        sys.exit("error: not inside a git repository")
    return Path(out.stdout.strip())


def git_common_dir(git, repo):
    # The *common* .git dir (shared across linked worktrees), so review artifacts
    # for every branch live in one durable, untracked store regardless of which
    # worktree generated them.
    out = (git("rev-parse", "--git-common-dir").strip() or ".git")
    return (Path(repo) / out).resolve()


def current_branch(git):
    b = git("rev-parse", "--abbrev-ref", "HEAD").strip()
    if not b or b == "HEAD":  # detached HEAD -> short SHA
        b = git("rev-parse", "--short", "HEAD").strip() or "detached"
    return b


def sanitize_branch(b):
    return re.sub(r"[^A-Za-z0-9._-]+", "-", b).strip("-") or "review"


def default_out_path(git, repo):
    # <git-common-dir>/review/<branch>/<branch>.html — inside .git, so it is
    # untracked by nature (no .gitignore needed), per-branch (no collisions when
    # multiple agents review different branches), and safe from `git clean -fdx`.
    branch = sanitize_branch(current_branch(git))
    return git_common_dir(git, repo) / "review" / branch / f"{branch}.html"


# ------------------------------- highlighting ---------------------------------
def highlight_line(text, state, lang):
    """Tokenize one source line. `state` is None or ('str'|'com', terminator)
    carried from a previous line (open docstring/string or block comment).
    Returns (tokens, new_state)."""
    out = []
    i, n = 0, len(text)
    if state is not None:
        kind, term = state
        idx = text.find(term)
        if idx == -1:
            return [(kind, text)], state
        out.append((kind, text[:idx + len(term)]))
        i = idx + len(term)
        state = None
    while i < n:
        c = text[i]
        if lang.block and text.startswith(lang.block[0], i):
            op, clo = lang.block
            end = text.find(clo, i + len(op))
            if end == -1:
                out.append(("com", text[i:]))
                state = ("com", clo)
                break
            out.append(("com", text[i:end + len(clo)]))
            i = end + len(clo)
            continue
        if any(text.startswith(p, i) for p in lang.line_comment):
            out.append(("com", text[i:]))
            break
        if lang.triple and (text.startswith('"""', i) or text.startswith("'''", i)):
            delim = text[i:i + 3]
            close = text.find(delim, i + 3)
            if close == -1:
                out.append(("str", text[i:]))
                state = ("str", delim)
                break
            out.append(("str", text[i:close + 3]))
            i = close + 3
            continue
        if c in lang.string_quotes:
            j = i + 1
            while j < n:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == c:
                    j += 1
                    break
                j += 1
            out.append(("str", text[i:j]))
            i = j
            continue
        if c.isdigit() or (c == "." and i + 1 < n and text[i + 1].isdigit()):
            j = i
            while j < n and (text[j].isalnum() or text[j] in "._xXeE"):
                j += 1
            out.append(("num", text[i:j]))
            i = j
            continue
        if c == "@" and text[:i].strip() == "":
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in "._"):
                j += 1
            out.append(("dec", text[i:j]))
            i = j
            continue
        if c.isalpha() or c == "_":
            j = i
            while j < n and (text[j].isalnum() or text[j] == "_"):
                j += 1
            word = text[i:j]
            if word in lang.keywords:
                out.append(("kw", word))
            else:
                k = j
                while k < n and text[k] == " ":
                    k += 1
                out.append(("fn" if k < n and text[k] == "(" else "id", word))
            i = j
            continue
        out.append(("op", c))
        i += 1
    return out, state


def prefix_states(text, lang):
    """Highlighter state entering every line of a file: `states[n - 1]` is the
    state line n starts in. A hunk whose first line sits inside a docstring or a
    block comment only knows that from the lines above it."""
    states, st = [None], None
    for line in text.splitlines():
        _, st = highlight_line(line, st, lang)
        states.append(st)
    return states


def state_at(states, line_no):
    return states[line_no - 1] if states and 1 <= line_no <= len(states) else None


def toks_to_html(toks):
    buf, plain = [], []
    for cls, txt in toks:
        if cls in TOKEN_CLASS:
            if plain:
                buf.append(html.escape("".join(plain)))
                plain = []
            buf.append(f'<span class="{TOKEN_CLASS[cls]}">{html.escape(txt)}</span>')
        else:
            plain.append(txt)
    if plain:
        buf.append(html.escape("".join(plain)))
    code = Code("".join(buf) or "&nbsp;")
    code.hang = wrap_hang(toks)
    return code


class Code(str):
    """One line's highlighted HTML. `hang` is the column the rows it wraps onto
    start at; it rides on the string so a diff record keeps its shape."""
    hang = 0


TAB_COLS = 8  # the page's tab-size
# What a comment line opens with before its text: the marker, then a list bullet.
_COMMENT_LEAD = re.compile(r"(?:#+!?|//+!?|/\*+|\*+(?!/))?[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?")


def wrap_hang(toks):
    """Column a line's wrapped rows start at. A code column is half the page, so
    long lines wrap, and a row restarting at the cell's edge breaks the block's
    indentation. Code hangs under its first character. A comment hangs under its
    text, past the marker and a list bullet, so the marker column keeps one
    marker per source line and a hand-aligned list stays aligned."""
    line = "".join(txt for _, txt in toks)
    body = line.lstrip(" \t")
    if not body:
        return 0
    lead = line[:len(line) - len(body)]
    first = next(kind for kind, txt in toks if txt.strip())
    if first == "com":
        lead += _COMMENT_LEAD.match(body).group()
    return len(lead.expandtabs(TAB_COLS))


def _hang_attr(code):
    hang = getattr(code, "hang", 0)
    return f' style="--hang:{hang}"' if hang else ''


# ------------------------------- diff parsing ---------------------------------
def split_hunks(diff_text):
    hunks, cur = [], None
    for line in diff_text.splitlines():
        if line.startswith("@@"):
            if cur is not None:
                hunks.append("\n".join(cur))
            cur = [line]
        elif cur is not None:
            cur.append(line)
    if cur is not None:
        hunks.append("\n".join(cur))
    return hunks


def parse_hunk(hunk_text, lang, seeds=None):
    """Return (header, [(kind, old_no, new_no, code_html), ...]).
    Tracks highlighter state separately for the old and new streams so multi-line
    docstrings / block comments colour correctly on both sides. `seeds` is the
    (old, new) output of `hunk_seeds`: the state each side carries into the
    hunk's first line, so a hunk opening mid-docstring reads as prose."""
    lines = hunk_text.splitlines()
    header = lines[0]
    m = HUNK_RE.match(header)
    old_no = int(m.group(1)) if m else 0
    new_no = int(m.group(2)) if m else 0
    st_old = state_at(seeds[0], old_no) if seeds else None
    st_new = state_at(seeds[1], new_no) if seeds else None
    recs = []
    for line in lines[1:]:
        if line.startswith("\\"):
            recs.append(("meta", None, None, html.escape(line)))
        elif line.startswith("+"):
            toks, st_new = highlight_line(line[1:], st_new, lang)
            recs.append(("add", None, new_no, toks_to_html(toks)))
            new_no += 1
        elif line.startswith("-"):
            toks, st_old = highlight_line(line[1:], st_old, lang)
            recs.append(("del", old_no, None, toks_to_html(toks)))
            old_no += 1
        else:
            text = line[1:] if line.startswith(" ") else line
            toks, st_old = highlight_line(text, st_old, lang)
            _, st_new = highlight_line(text, st_new, lang)
            recs.append(("ctx", old_no, new_no, toks_to_html(toks)))
            old_no += 1
            new_no += 1
    return header, recs


def _side(rec, side):
    if rec is None:
        return '<td class="ln empty"></td><td class="code empty"></td>'
    cls, num, code = rec
    # CONTRACT (PROTOCOL.md): data-side + data-line are load-bearing — the review
    # host reads them to anchor comments to file:line:side, and the cell's
    # textContent is the snippet used for re-anchoring. Don't drop/rename them;
    # `review.py --check <page>` verifies they survive.
    attr = f' data-side="{side}" data-line="{num}"' if num else ''
    return (f'<td class="ln {cls}"{attr}>{num or ""}</td>'
            f'<td class="code {cls}"{attr}{_hang_attr(code)}>{code}</td>')


def render_split(header, recs):
    # The rows are in groups (tbody): each change, its removed lines beside
    # its added ones, is a group of its own (`chg`), and what lies between
    # two changes is another. Side by side the groups show nothing. In one
    # column (the page's narrow layout, TEMPLATE) a group is what the cells
    # are put in order within: a change's old lines over its new ones, a row
    # saying where it is in its change (--o), as a unified diff has them.
    groups = []  # [is a change, rows]
    def put(row, change=False, new=False):
        if new or not groups or groups[-1][0] != change:
            groups.append([change, []])
        groups[-1][1].append(row)
    if header:
        put(f'<tr class="hh"><td class="code" colspan="4">{html.escape(header)}</td></tr>')
    i, n = 0, len(recs)
    while i < n:
        kind, old, new, code = recs[i]
        if kind == "ctx":
            put(f"<tr>{_side(('ctx', old, code), 'old')}{_side(('ctx', new, code), 'new')}</tr>")
            i += 1
        elif kind in ("del", "add"):
            dels, adds = [], []
            while i < n and recs[i][0] == "del":
                dels.append(recs[i]); i += 1
            while i < n and recs[i][0] == "add":
                adds.append(recs[i]); i += 1
            for k in range(max(len(dels), len(adds))):
                d = dels[k] if k < len(dels) else None
                a = adds[k] if k < len(adds) else None
                left = ("del", d[1], d[3]) if d else None
                right = ("add", a[2], a[3]) if a else None
                put(f'<tr style="--o:{k + 1}">{_side(left, "old")}{_side(right, "new")}</tr>',
                    change=True, new=k == 0)
        else:
            put(f'<tr class="meta"><td class="ln empty"></td><td class="code" colspan="3">{code}</td></tr>')
            i += 1
    rows = [('<tbody class="chg">' if change else "<tbody>") + "".join(group) + "</tbody>"
            for change, group in groups]
    # The header is the first row and spans all four cells. Under fixed table
    # layout Chromium would otherwise divide that row into four equal columns,
    # turning each 48px line-number gutter into a quarter of the viewport. The
    # colgroup makes the invariant explicit: gutter + code | gutter + code.
    cols = ('<colgroup><col class="gutter"><col class="source">'
            '<col class="gutter"><col class="source"></colgroup>')
    return '<table class="d-split">' + cols + "".join(rows) + "</table>"


# ------------------------------- content blocks -------------------------------
def commit_message_html(git, ref, strip_prefixes):
    raw = git("log", "-1", "--format=%B", ref).splitlines()
    lines = [ln for ln in raw if not ln.strip().startswith(tuple(strip_prefixes))]
    while lines and not lines[-1].strip():
        lines.pop()
    while lines and not lines[0].strip():
        lines.pop(0)
    if not lines:
        return ""
    subject = html.escape(lines[0])
    paras, cur = [], []
    for line in lines[1:]:
        if line.strip():
            cur.append(line.strip())
        elif cur:
            paras.append(" ".join(cur)); cur = []
    if cur:
        paras.append(" ".join(cur))
    body = "".join(f"<p>{html.escape(p)}</p>" for p in paras)
    return f'<div class="commit-subject">{subject}</div><div class="commit-body">{body}</div>'


def numstat(git, diff_args):
    rows = {}
    for line in git("diff", *diff_args, "--numstat").splitlines():
        parts = line.split("\t")
        if len(parts) == 3:
            add, dele, path = parts
            rows[path] = (add, dele)
    return rows


def notes_for(hunk_text, hunk_specs):
    return [h.get("note_html", h.get("note", "")) for h in hunk_specs if h.get("match", "") in hunk_text]


# ------------------------------- page assembly --------------------------------
# ----------------------- rendered markdown diff (preview) ---------------------
MARKDOWN_EXTS = {"md", "markdown", "mdown", "mkd", "mkdn"}


def is_markdown_path(path):
    return "." in path and path.rsplit(".", 1)[-1].lower() in MARKDOWN_EXTS


_MD_AVAILABLE = None
_MD = None


def md_available():
    global _MD_AVAILABLE
    if _MD_AVAILABLE is None:
        try:
            import markdown_it  # noqa: F401
            _MD_AVAILABLE = True
        except ImportError:
            _MD_AVAILABLE = False
            print("hint: `pip install markdown-it-py` to render .md files as rendered diffs "
                  "(falling back to source diff)", file=sys.stderr)
    return _MD_AVAILABLE


def md_parser():
    global _MD
    if _MD is None:
        try:
            from markdown_it import MarkdownIt
        except ImportError:
            # No silent fallback — for a dev tool, surface a missing dependency
            # clearly (exact Python + install command) so it's fixed, not masked
            # behind a degraded render you notice later. The clean message (not a
            # raw traceback) lands in the host's copyable error toast.
            sys.exit(
                "error: markdown-it-py is required to render reviews but isn't installed "
                f"for this Python ({sys.executable}, {sys.version.split()[0]}). Install it:\n"
                f"  {sys.executable} -m pip install markdown-it-py")
        # "default" ≈ the markdown-it config the agent-term viewer uses (tables +
        # strikethrough; html disabled so embedded HTML can't break structure).
        _MD = MarkdownIt("default", {"html": False})
    return _MD


def md_render(text):
    return md_parser().render(text or "")


# Two short columns only pay off when there's enough prose; below the threshold a
# single column at a readable measure beats choppy little columns. Estimate the
# block's height at the single-column measure (~75 chars/line, each paragraph at
# least one line) and only spread when each of the two columns would still hold a
# healthy stack of lines.
PROSE_SPREAD_MIN_LINES = 10

def prose_wants_spread(text):
    lines = 0
    for block in re.split(r"\n\s*\n", (text or "").strip()):
        block = block.strip()
        if block:
            lines += max(1, (len(block) + 74) // 75)
    return lines >= PROSE_SPREAD_MIN_LINES


def git_show(git, ref, path):
    # File content at <ref>, or "" if it doesn't exist there (added/deleted file).
    return git("show", f"{ref}:{path}")


def file_versions(git, diff_args, repo, path):
    """(old_text, new_text) for a file, matching review's diff scope: a range
    A..B compares the two refs; a base ref compares that ref -> the working tree."""
    spec = diff_args[0] if diff_args else "HEAD"
    if ".." in spec:
        parts = [s for s in spec.replace("...", "..").split("..") if s]
        base_ref = parts[0] if parts else "HEAD"
        new_ref = parts[-1] if len(parts) > 1 else "HEAD"
        return git_show(git, base_ref, path), git_show(git, new_ref, path)
    old = git_show(git, spec, path)
    wt = Path(repo) / path
    new = wt.read_text(encoding="utf-8", errors="replace") if wt.exists() else ""
    return old, new


def hunk_seeds(git, diff_args, repo, path, lang):
    """(old_states, new_states) for a file — per side, since a hunk can start
    inside a comment on one side and outside it on the other."""
    old_text, new_text = file_versions(git, diff_args, repo, path)
    return prefix_states(old_text, lang), prefix_states(new_text, lang)


# Word/tag-aware HTML diff (in-house htmldiff on stdlib difflib): diff the rendered
# HTML at word granularity, wrapping changed TEXT runs in <ins>/<del> and emitting
# element tags verbatim so the document structure is never broken.
_HTML_TOKEN_RE = re.compile(r"<[^>]+>|&[#0-9A-Za-z]+;|[^<>&\s]+|\s+")


def _wrap_run(kind, toks):
    out, buf = [], []

    def flush():
        if not buf:
            return
        text = "".join(buf)
        out.append(f"<{kind}>{text}</{kind}>" if text.strip() else text)
        buf.clear()

    for t in toks:
        if t.startswith("<") and t.endswith(">"):  # element tag → emit verbatim
            flush()
            out.append(t)
        else:
            buf.append(t)
    flush()
    return "".join(out)


def html_word_diff(old_html, new_html):
    a = _HTML_TOKEN_RE.findall(old_html)
    b = _HTML_TOKEN_RE.findall(new_html)
    sm = difflib.SequenceMatcher(a=a, b=b, autojunk=False)
    out = []
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            out.append("".join(b[j1:j2]))
        elif op == "delete":
            out.append(_wrap_run("del", a[i1:i2]))
        elif op == "insert":
            out.append(_wrap_run("ins", b[j1:j2]))
        else:  # replace
            out.append(_wrap_run("del", a[i1:i2]))
            out.append(_wrap_run("ins", b[j1:j2]))
    return "".join(out)


# A markdown embed shows only the blocks that changed, optionally restricted to
# a source line range: a range can cut a paragraph or a list in half, and a slice
# rendered alone loses the link definitions the rest of the file holds. So both
# sides are parsed whole and compared block by block on their rendered HTML, which
# also means a reflow that renders the same is not a change.
# `key` is what two blocks must share to be unchanged; `words` is what they're compared
# on when they differ. `list_tag` and `number` place a list item back in a list; empty
# for other blocks.
MdBlock = collections.namedtuple("MdBlock", "tag html key words start end list_tag number")

MD_HEADING_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
# Share of words two changed blocks must have in common to read as one block edited
# in place. Below it, marking up one as the other shows noise; they read better as
# one block removed and another added.
MD_SAME_BLOCK_RATIO = 0.5
_MD_PRE_OR_SPACE = re.compile(r"(<pre>.*?</pre>)|\s+", re.S)


def _md_block_key(html_str, list_tag):
    """Comparison key for a block. A soft line break renders as a newline, so runs of
    whitespace compare equal, except in code where they show. A list item's number is
    not in the key, so inserting an item doesn't mark the ones after it as changed."""
    return list_tag, _MD_PRE_OR_SPACE.sub(lambda m: m.group(1) or " ", html_str)


def _md_blocks(text):
    """The document's blocks in source order: each top-level block, with a list
    split into its items so that editing one item doesn't bring in the whole list."""
    md = md_parser()
    env = {}
    tokens = md.parse(text or "", env)

    def block(toks, list_tag="", number=0):
        head = toks[0]
        rendered = md.renderer.render(toks, md.options, env)
        return MdBlock(head.tag, rendered, _md_block_key(rendered, list_tag),
                       _visible_text(rendered).split(),
                       head.map[0], head.map[1], list_tag, number)

    blocks, first = [], 0
    for i, tok in enumerate(tokens):
        if tok.level or tok.nesting > 0:
            continue  # inside a block; a level-0 close or leaf token ends one
        span, first = tokens[first:i + 1], i + 1
        head = span[0]
        if head.type not in ("bullet_list_open", "ordered_list_open"):
            blocks.append(block(span))
            continue
        start = head.attrGet("start")
        number = 1 if start is None else int(start)
        item_first = 1
        for k, t in enumerate(span):
            if t.type == "list_item_close" and t.level == 1:
                blocks.append(block(span[item_first:k + 1], head.tag, number))
                number += 1
                item_first = k + 1
    return blocks


def _pair_changed_blocks(olds, news):
    """Pair blocks from one changed stretch, in order: [(old | None, new | None)].
    Takes the most alike pair and recurses on each side of it, so an edit to one
    of several adjacent blocks stays with that block's previous version. Only
    blocks of one element pair, since word-diffing two would interleave their tags."""
    best, at = 0, None
    for j, new in enumerate(news):
        sm = difflib.SequenceMatcher(None, [], new.words, autojunk=False)
        for i, old in enumerate(olds):
            if old.tag != new.tag:
                continue
            sm.set_seq1(old.words)
            if sm.real_quick_ratio() > best and sm.quick_ratio() > best and sm.ratio() > best:
                best, at = sm.ratio(), (i, j)
    if best < MD_SAME_BLOCK_RATIO:
        return [(old, None) for old in olds] + [(None, new) for new in news]
    i, j = at
    return (_pair_changed_blocks(olds[:i], news[:j]) + [(olds[i], news[j])]
            + _pair_changed_blocks(olds[i + 1:], news[j + 1:]))


def _align_md_blocks(olds, news):
    """Every block of both sides in document order: [(old | None, new | None)]. A
    pair with equal keys is unchanged."""
    sm = difflib.SequenceMatcher(None, [b.key for b in olds], [b.key for b in news], autojunk=False)
    ops = []
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            ops.extend(zip(olds[i1:i2], news[j1:j2]))
        else:
            ops.extend(_pair_changed_blocks(olds[i1:i2], news[j1:j2]))
    return ops


def _md_changed_runs(ops, lo=None, hi=None):
    """Runs of adjacent changed blocks, optionally touching new-side lines [lo, hi],
    each as (heading it sits under, ops); the heading is blank when the run opens on one.
    A removed block has no new-side lines, so it counts when the gap it left
    between the surviving blocks reaches the range: a removal right at the edge of
    a range is shown, rather than hidden by an off-by-one in the agent's numbers."""
    gap_ends, at = [], float("inf")
    for _, new in reversed(ops):
        if new:
            at = new.start
        gap_ends.append(at)
    gap_ends.reverse()

    runs, run, heading, gap_start = [], None, "", 0
    for (old, new), gap_end in zip(ops, gap_ends):
        if new:
            hit = (not old or old.key != new.key) and (lo is None or new.start < hi and new.end >= lo)
        else:
            hit = lo is None or gap_start <= hi and lo - 1 <= gap_end
        if hit:
            if run is None:
                run = []
                runs.append(("" if (new or old).tag in MD_HEADING_TAGS else heading, run))
            run.append((old, new))
        else:
            run = None
        if new:
            gap_start = new.end
            if new.tag in MD_HEADING_TAGS:
                heading = _visible_text(new.html)
    return runs


def _render_md_run(run):
    """A run's word-diffed blocks, with adjacent list items back in one list."""
    out, open_tag = [], ""
    for old, new in run:
        shown = new or old
        if open_tag != shown.list_tag:
            if open_tag:
                out.append(f"</{open_tag}>\n")
            open_tag = shown.list_tag
            if open_tag:
                start = f' start="{shown.number}"' if open_tag == "ol" and shown.number != 1 else ""
                out.append(f"<{open_tag}{start}>\n")
        out.append(html_word_diff(old.html if old else "", new.html if new else ""))
    if open_tag:
        out.append(f"</{open_tag}>\n")
    return "".join(out)


def render_markdown_diff(git, diff_args, repo, path, lo=None, hi=None):
    """The rendered diff of changed blocks, optionally within new-side lines
    [lo, hi]; "" when none did. Each run of blocks is its own .md-render, so the
    host's nearest-heading lookup can't name a heading from an earlier run. A band
    above it says which section it's in and, past the first run, that text was skipped."""
    old_text, new_text = file_versions(git, diff_args, repo, path)
    ops = _align_md_blocks(_md_blocks(old_text), _md_blocks(new_text))
    if lo is not None:
        lo, hi = int(lo), int(hi)
    out = []
    for k, (heading, run) in enumerate(_md_changed_runs(ops, lo, hi)):
        band = " ".join(part for part in ("⋯" if k else "", heading) if part)
        if band:
            out.append(f'<div class="md-hh">{html.escape(band)}</div>')
        out.append(f'<div class="md-render">{_render_md_run(run)}</div>')
    return "\n".join(out)


# ----------------------- review package (markdown data model) -----------------
# A package is a markdown file: YAML-ish frontmatter (scope) + body of headings /
# prose / `:::diff` and `:::code` directives. We render it to the same HTML the
# host parses (commit message + the agent's organized, explained diff). See
# authoring.md.

_DIFF_DIRECTIVE = re.compile(r"^:::diff\s+(\S+)(?:\s+L(\d+)-(\d+))?\s*$")
_CODE_DIRECTIVE = re.compile(r"^:::code\s+(\S+)(?:\s+L(\d+)-(\d+))?\s*$")
# Any line that opens like a directive. One that then fails the strict form above
# is a malformed directive, never prose: falling through silently would hide an
# agent's typo (`L42`, `L42:50`) inside a paragraph.
_DIRECTIVE_HEAD = re.compile(r"^:::(diff|code)\b")


def parse_frontmatter(text):
    """Return (meta, body). Frontmatter is a leading `---`-fenced block of simple
    `key: value` lines (no nested YAML needed — scope is all we read)."""
    meta = {}
    body = text
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            for line in text[3:end].splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    meta[k.strip()] = v.strip()
            body = text[end + 4:].lstrip("\n")
    return meta, body


def parse_directive(line):
    """(kind, path, lo, hi) for a `:::diff` / `:::code` line, else None. Missing
    ranges are recognized so the renderer can report that they are required."""
    text = line.strip()
    for kind, rx in (("diff", _DIFF_DIRECTIVE), ("code", _CODE_DIRECTIVE)):
        m = rx.match(text)
        if m:
            return kind, m.group(1), m.group(2), m.group(3)
    return None


def render_bad_directive(line, errors):
    """A `:::diff` / `:::code` line that doesn't parse renders as a problem card
    where its block would be, and joins the directive errors."""
    text = line.strip()
    kind = _DIRECTIVE_HEAD.match(text).group(1)
    form = f":::{kind} <path> L<start>-<end>"
    msg = f"malformed directive; write {form}; a single line is L42-42"
    errors.append(f"{text}: {msg}")
    return (f'<section class="card file"><h2><code>{html.escape(text)}</code>'
            f' <span class="cv-tag warn">malformed</span></h2>'
            f'<div class="why muted">({html.escape(msg)})</div></section>')


def _index_recs(index, path, recs):
    fidx = index.setdefault(path, {"old": {}, "new": {}})
    for kind, old, new, code in recs:
        if kind == "meta":
            continue
        txt = _norm_snip(code)
        if not txt:
            continue
        if old is not None:
            fidx["old"].setdefault(txt, []).append(str(old))
        if new is not None:
            fidx["new"].setdefault(txt, []).append(str(new))


def _recs_in_range(all_recs, lo, hi):
    """Contiguous slice of (hunk, rec) pairs covering new-side lines [lo, hi] —
    deletions belong to the next new-side line, or the gap after the last one.
    A deleted file has no new-side lines, so its deletion point is line 1."""
    lo, hi = int(lo), int(hi)
    # Seed each hunk's trailing deletion point, then walk back so removals before
    # an addition or surviving context line inherit that line's number.
    line_at = {h: n + 1 for h, (_, _, n, _) in all_recs if n is not None}
    idxs = []
    for i in range(len(all_recs) - 1, -1, -1):
        h, (kind, _, new, _) = all_recs[i]
        if new is not None:
            line_at[h] = new
            line = new
        elif kind == "del":
            line = line_at.get(h, 1)
        else:
            continue
        if lo <= line <= hi:
            idxs.append(i)
    return all_recs[idxs[-1]:idxs[0] + 1] if idxs else []


def _indent(line):
    text = line.expandtabs()
    return len(text) - len(text.lstrip())


def _open_at_end(lines, states, lang, first, last):
    """True when a parenthesis, bracket, string or block comment opened within
    lines [first, last] is still open after `last`. `states` is `prefix_states`
    of the same text. Braces are left out: a block or a literal cut between two
    of its entries still shows whole statements."""
    if state_at(states, last + 1) is not None:
        opened = last
        while opened > first and state_at(states, opened) is not None:
            opened -= 1
        if state_at(states, opened) is None:
            return True
    depth = low = 0
    for n in range(first, last + 1):
        toks, _ = highlight_line(lines[n - 1], state_at(states, n), lang)
        for cls, txt in toks:
            if cls != "op":
                continue
            if txt in "([":
                depth += 1
            elif txt in ")]":
                depth -= 1
                low = min(low, depth)
    return depth > low


# Either way round: the fragment may be the range running short, or one line of
# the next statement taken in.
_CUT_FIX = {"starts": "start the range where a statement starts",
            "ends": "end the range where a statement ends"}


def _cut_statements(lines, states, lang, first, last, hidden):
    """Where the slice [first, last] of new-side `lines` cuts a statement in two
    and the other part is a changed line no block shows (`hidden(n)`), as
    [(edge, line)]: the edge that cuts, and the hidden line across it.

    The end cuts when something the slice opened is still open, or when the next
    line is indented under the last one: a continuation line, or the body of a
    header. The start cuts only when the hidden lines right above leave something
    open; a slice that opens under a hidden `if` is a few statements of its body,
    which is a choice. So is any edge on a blank line or after a whole statement,
    however much changed code lies beyond it: this is not a coverage check."""
    cuts = []
    if first > 1 and hidden(first - 1):
        top = first - 1
        while top > 1 and hidden(top - 1):
            top -= 1
        if _open_at_end(lines, states, lang, top, first - 1):
            cuts.append(("starts", first - 1))
    if last < len(lines) and hidden(last + 1):
        here, after = lines[last - 1], lines[last]
        under = here.strip() and after.strip() and _indent(after) > _indent(here)
        if under or _open_at_end(lines, states, lang, first, last):
            cuts.append(("ends", last + 1))
    return cuts


def render_diff_embed(git, diff_args, repo, path, lo, hi, index, errors, shown=()):
    """Render one `:::diff` embed as a file section, pulling the diff from git.
    Records structural problems into `errors` (the page's errors banner + sidecar).
    `shown` is every `:::diff` range the package gives this path, as (lo, hi)."""
    out = [f'<section id="{block_anchor(path, lo, hi)}" class="card file" data-path="{html.escape(path)}">']
    rng = f' <span class="stat">L{lo}-{hi}</span>' if lo and hi else ''
    dirty = (' <span class="dirty" title="working tree differs from this snapshot — '
             'uncommitted changes are not shown here">● uncommitted</span>'
             if _is_dirty(git, diff_args, path) else '')
    head = len(out)
    out.append(f'<h2><code>{html.escape(path)}</code>{rng}{dirty}</h2>')

    if not (lo and hi):
        msg = ":::diff needs a line range: L<start>-<end>"
        errors.append(f"{path}: {msg}")
        out.append(f'<div class="why muted">({html.escape(msg)})</div></section>')
        return "\n".join(out)

    if is_markdown_path(path) and md_available():
        shown = render_markdown_diff(git, diff_args, repo, path, lo, hi)
        if not shown:
            errors.append(f"{path}: no rendered change in range L{lo}-{hi}.")
            shown = f'<div class="why muted">(no rendered change in L{lo}-{hi})</div>'
        out.append(f'{shown}</section>')
        return "\n".join(out)

    hunks = split_hunks(git("diff", *diff_args, "--", path))
    if not hunks:
        errors.append(f"{path}: no changes in this diff scope (nothing to embed).")
        out.append('<div class="why muted">(no changes for this path in scope)</div></section>')
        return "\n".join(out)

    lang = lang_for(path)
    old_text, new_text = file_versions(git, diff_args, repo, path)
    seeds = prefix_states(old_text, lang), prefix_states(new_text, lang)
    parsed = [parse_hunk(h, lang, seeds) for h in hunks]
    picked = _recs_in_range(
        [(n, rec) for n, (_, recs) in enumerate(parsed) for rec in recs], lo, hi)
    if not picked:
        errors.append(f"{path}: no changed lines in range L{lo}-{hi}.")
        out.append(f'<div class="why muted">(no changed lines in L{lo}-{hi})</div></section>')
        return "\n".join(out)
    # A range that stops inside a statement shows a fragment and nothing says the
    # rest exists, so the pill and the error do.
    lines_shown = [rec[2] for _, rec in picked if rec[2] is not None]
    if lines_shown:
        added = {rec[2] for _, recs in parsed for rec in recs if rec[0] == "add"}
        cuts = _cut_statements(
            new_text.splitlines(), seeds[1], lang, lines_shown[0], lines_shown[-1],
            lambda n: n in added and not any(a <= n <= b for a, b in shown))
        for edge, line in cuts:
            errors.append(f"{path}: L{lo}-{hi} {edge} partway through a statement: L{line} is part of it, "
                          f"is changed too, and no :::diff shows it; {_CUT_FIX[edge]}.")
        if cuts:
            pill = " and ".join(edge for edge, _ in cuts) + " mid-statement"
            out[head] = out[head].replace("</h2>", f' <span class="cv-tag warn">{pill}</span></h2>')
    # The card heading already identifies this exact path and range, so the
    # first part carries no header: repeating that label adds no information
    # and consumes a row. A range that spans hunks gives each later part its
    # hunk header, so the unchanged lines between them read as a gap.
    parts = []
    for n, rec in picked:
        if not parts or parts[-1][0] != n:
            parts.append((n, []))
        parts[-1][1].append(rec)
    for k, (n, recs) in enumerate(parts):
        _index_recs(index, path, recs)
        out.append(f'<div class="diff">{render_split(parsed[n][0] if k else None, recs)}</div>')
    out.append("</section>")
    return "\n".join(out)


def _changed_in_range(hunks, lo, hi):
    """New-side line numbers the diff added within [lo, hi], plus how many
    deletions fall strictly inside the slice (between two of its lines). A
    :::code block renders the tip's text, so additions show as lines and can be
    tinted; deletions have no line to tint and only count toward the pill."""
    added, deleted = set(), 0
    for h in hunks:
        lines = h.splitlines()
        m = HUNK_RE.match(lines[0])
        new_no = int(m.group(2)) if m else 0
        for line in lines[1:]:
            if line.startswith("\\"):
                continue
            if line.startswith("+"):
                if lo <= new_no <= hi:
                    added.add(new_no)
                new_no += 1
            elif line.startswith("-"):
                if lo < new_no <= hi:
                    deleted += 1
            else:
                new_no += 1
    return added, deleted


# Git's own move detection marks each changed line as moved or not, across every
# file in the diff, but only through colours: each kind gets a colour of its own
# here and the parser reads them back. A line counts as moved only inside a block
# of at least 20 letters and digits whose text was removed elsewhere in the range,
# the whole block shifted in indentation at most. So a lone `}` never counts, a
# copy whose original stays is not a move, and an edited line stays an addition.
_MOVE_COLORS = {"old": "red", "new": "green", "oldMoved": "magenta", "newMoved": "blue",
                "oldMovedAlternative": "magenta", "newMovedAlternative": "blue",
                "frag": "yellow", "meta": "bold", "func": "normal", "context": "normal",
                "commit": "normal", "whitespace": "normal"}
_OLD_MOVED, _NEW_MOVED = "\x1b[35m", "\x1b[34m"
_SGR = re.compile(r"\x1b\[[0-9;]*m")


def moved_lines(git, diff_args):
    """{(side, path): {line: text}} for every line git's move detection marks as
    moved in the range: side "new" keys the tip's line numbers, "old" the base's.
    A path git quotes (unusual characters) is skipped, so its lines stay changed."""
    cfg = ["-c", "core.quotePath=false"]
    for key, color in _MOVE_COLORS.items():
        cfg += ["-c", f"color.diff.{key}={color}"]
    out = git(*cfg, "diff", "--color=always", "--color-moved=blocks",
              "--color-moved-ws=allow-indentation-change", "--ws-error-highlight=none",
              "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", "-U0", *diff_args)
    moved, old_path, new_path, in_hunk, old_no, new_no = {}, None, None, False, 0, 0
    for raw in out.splitlines():
        line = _SGR.sub("", raw)
        if line.startswith("diff --git "):
            old_path = new_path = None
            in_hunk = False
        elif not in_hunk and line.startswith("--- "):
            old_path = line[6:] if line.startswith("--- a/") else None
        elif not in_hunk and line.startswith("+++ "):
            new_path = line[6:] if line.startswith("+++ b/") else None
        elif line.startswith("@@"):
            m = HUNK_RE.match(line)
            in_hunk = bool(m)
            if m:
                old_no, new_no = int(m.group(1)), int(m.group(2))
        elif in_hunk and line.startswith("+"):
            if new_path and raw.startswith(_NEW_MOVED):
                moved.setdefault(("new", new_path), {})[new_no] = line[1:]
            new_no += 1
        elif in_hunk and line.startswith("-"):
            if old_path and raw.startswith(_OLD_MOVED):
                moved.setdefault(("old", old_path), {})[old_no] = line[1:]
            old_no += 1
    return moved


def _runs(numbered):
    """Split [(line, text), ...] (sorted) into runs of consecutive lines."""
    runs = []
    for ln, text in numbered:
        if runs and runs[-1][-1][0] == ln - 1:
            runs[-1].append((ln, text))
        else:
            runs.append([(ln, text)])
    return runs


def move_sources(here, moved):
    """Where moved lines came from, as [(path, lo, hi)] in the base. `here` is
    [(tip line, text)]; each run of it is matched greedily, longest first, against
    the runs git marked as moved out, by text with indentation set aside (git has
    already checked the shift). Two pieces from one file merge when the gap
    between them is the same on both sides, as around a line edited in place."""
    sources = [(path, run) for (side, path), lines in moved.items() if side == "old"
               for run in _runs((ln, lines[ln].strip()) for ln in sorted(lines))]
    pieces = []  # (path, base lo, base hi, tip lo, tip hi)
    for run in _runs(here):
        want = [text.strip() for _, text in run]
        i = 0
        while i < len(want):
            best = None
            for path, src in sources:
                for j in range(len(src)):
                    k = 0
                    while i + k < len(want) and j + k < len(src) and src[j + k][1] == want[i + k]:
                        k += 1
                    if k and (best is None or k > best[0]):
                        best = (k, path, src[j][0], src[j + k - 1][0])
            if best is None:
                i += 1
                continue
            k, path, a, b = best
            pieces.append((path, a, b, run[i][0], run[i + k - 1][0]))
            i += k
    found = []
    for path, a, b, t_lo, t_hi in pieces:
        if found and found[-1][0] == path and a - found[-1][2] == t_lo - found[-1][4] > 0:
            found[-1] = (path, found[-1][1], b, found[-1][3], t_hi)
        else:
            found.append((path, a, b, t_lo, t_hi))
    return [(path, a, b) for path, a, b, _, _ in found]


def render_code_embed(git, diff_args, repo, tip, path, lo, hi, text_html, note_n, index, errors, moved):
    """Render one `:::code` embed: the slice of `path` as it stands at the range
    tip, in the split diff's own geometry. The code is unchanged by definition, so
    the old side would only repeat it — that column carries the paragraphs the
    agent wrote right before the directive instead, and the code takes the new
    side's column at exactly a diff side's width (one code width page-wide).
    Cells carry data-side="new" + data-line like diff cells, so the host comments
    on them and re-anchors them the same way. A line the diff added inside the
    slice keeps the diff's tint, and the header pill says whether the slice is
    unchanged: a context block can never hide a change. A line git's move
    detection marks as moved (`moved`, from `moved_lines`) is not a change: it
    takes a tint of its own, and a pill names where it came from."""
    sid = block_anchor(path, lo, hi, "code")
    out = [f'<section id="{sid}" class="card file" data-path="{html.escape(path)}">']
    rng = f' <span class="stat">L{lo}-{hi}</span>' if lo and hi else ''
    dirty = (' <span class="dirty" title="working tree differs from this snapshot — '
             'uncommitted changes are not shown here">● uncommitted</span>'
             if _is_dirty(git, diff_args, path) else '')

    def finish(pill, body):
        out.append(f'<h2><code>{html.escape(path)}</code>{rng}{pill}{dirty}</h2>')
        out.append(body)
        out.append("</section>")
        return "\n".join(out)

    def problem(msg):
        errors.append(f"{path}: {msg}")
        return finish('', f'<div class="why muted">({html.escape(msg)})</div>')

    if not (lo and hi):
        return problem(":::code needs a line range: L<start>-<end>")
    lo_i, hi_i = int(lo), int(hi)
    if hi_i < lo_i:
        return problem(f"L{lo}-{hi} is an empty range")
    if not git("ls-tree", "--name-only", tip, "--", path).strip():
        return problem(f"no such file at {tip}")
    text = git_show(git, tip, path)
    lines = text.splitlines()
    n = len(lines)
    if lo_i > n:
        return problem(f"L{lo}-{hi} starts past the end of the file ({n} lines)")
    clipped = hi_i > n
    if clipped:
        errors.append(f"{path}: L{lo}-{hi} ends past the end of the file ({n} lines); rendered to line {n}.")
        hi_i = n

    lang = lang_for(path)
    st = state_at(prefix_states(text, lang), lo_i)
    added, deleted = _changed_in_range(split_hunks(git("diff", *diff_args, "--", path)), lo_i, hi_i)
    moved_in = moved.get(("new", path), {})
    moved_here = {ln for ln in added if ln in moved_in}
    added -= moved_here
    rows, recs = [], []
    for ln in range(lo_i, hi_i + 1):
        toks, st = highlight_line(lines[ln - 1], st, lang)
        code = toks_to_html(toks)
        recs.append(("ctx", None, ln, code))  # new side only: that is the side it shows
        cls = " add" if ln in added else " mv" if ln in moved_here else ""
        attr = f' data-side="new" data-line="{ln}"'
        rows.append(f'<tr><td class="ln{cls}"{attr}>{ln}</td>'
                    f'<td class="code{cls}"{attr}{_hang_attr(code)}>{code}</td></tr>')
    _index_recs(index, path, recs)
    if clipped:
        rows.append(f'<tr class="meta"><td class="ln empty"></td><td class="code">(file ends at line {n})</td></tr>')

    pill = ""
    if moved_here:
        sources = move_sources([(ln, lines[ln - 1]) for ln in sorted(moved_here)], moved)
        where = ", ".join(f"{p} L{a}-{b}" for p, a, b in sources) or "elsewhere in the range"
        pill = f' <span class="cv-tag mv">moved from {html.escape(where)}</span>'
    changed = len(added) + deleted
    if changed:
        noun = "line" if changed == 1 else "lines"
        pill += f' <span class="cv-tag warn">{changed} {noun} changed</span>'
        errors.append(f"{path}: :::code L{lo}-{hi} overlaps the diff ({changed} changed {noun}); "
                      f"show changed code with :::diff.")
    elif not moved_here:
        pill = ' <span class="cv-tag">unchanged</span>'
    left = (f'<section class="cv-text prose-region" data-path="(note {note_n})">'
            f'<div class="md-render">{text_html}</div></section>'
            if text_html else '<div class="cv-text cv-empty"></div>')
    cols = '<colgroup><col class="gutter"><col class="source"></colgroup>'
    body = (f'<div class="cv">{left}<div class="cv-code"><table class="d-code">{cols}'
            f'{"".join(rows)}</table></div></div>')
    return finish(pill, body)


_REF_SUFFIX = re.compile(r"[~^].*$")


def _scope_base(meta):
    """The ref a package's diff scope is anchored to — its base (left) endpoint.
    The tip is allowed to track HEAD; only the base needs to be stable."""
    if meta.get("range"):
        left = meta["range"].replace("...", "..").split("..")[0].strip()
        return left or "HEAD"   # an empty left endpoint means git falls back to HEAD
    if meta.get("base"):
        return meta["base"].strip()
    return None


def _is_head_relative(ref):
    """True if `ref` is HEAD-relative (HEAD, @, HEAD~N, HEAD^, *_HEAD). Such a
    base moves with every commit, so the same package silently re-scopes. A
    branch or SHA base is stable in meaning, so those are fine."""
    base = _REF_SUFFIX.sub("", ref).strip()
    return not base or base == "@" or base == "HEAD" or base.endswith("_HEAD")


def _scope_label(git, meta):
    """Resolve the scope to short SHAs for provenance: 'abc1234 → def5678', or
    'abc1234 → working tree' for a base ref. The agent writes a stable ref; the
    page records the exact snapshot, so no commit hash is needed in the package."""
    def short(ref):
        return git("rev-parse", "--short", ref).strip() or ref
    if meta.get("range"):
        parts = meta["range"].replace("...", "..").split("..")
        a = parts[0].strip() or "HEAD"
        b = (parts[1].strip() if len(parts) > 1 and parts[1].strip() else "HEAD")
        return f"{short(a)} → {short(b)}"
    if meta.get("base"):
        return f"{short(meta['base'].strip())} → working tree"
    return ""


def _scope_error_page(meta, slug, message):
    """Minimal page surfacing a scope error (rejected base / missing range) as a big
    red banner with a Notify-agent button. No auto-prompt — the user clicks Notify
    to ask the agent to set a committed range; the open viewer re-renders on its own
    once it does, so there's no need to re-open the link."""
    title = meta.get("title") or "Code review"
    main = ['<main>',
            f'<div class="rv-dirty-banner">⚠ {html.escape(message)}'
            f'<button class="rv-regen" data-rv-regen="scope">Notify agent</button></div>',
            '<p class="rv-waiting">Click “Notify agent” to ask the agent to set a '
            'committed range; this view updates on its own once it does.</p>',
            '<header class="page-head">', f'<h1>{html.escape(title)}</h1>', '</header>',
            '</main>']
    nav = ['<nav id="toc"><div class="toc-head">'
           f'<span class="toc-title">{html.escape(title)}</span></div></nav>']
    page = TEMPLATE.replace("__TITLE__", html.escape(title)) \
                   .replace("__SLUG__", html.escape(slug)) \
                   .replace("__NAV__", "\n".join(nav)) \
                   .replace("__MAIN__", "\n".join(main))
    return page, {}, [message]


def _mismatch_banner(dirty, drift, head_label="", tip=""):
    """Big red banner + a 'Notify agent' button when the review is out of date vs
    the working state. Returns '' when in sync. The text is for the user — it says
    plainly what's missing, and when the branch has diverged it names where HEAD
    is so the user sees they've switched. The button carries only a kind (refresh /
    diverged) — the host maps it to a fixed prompt, so a page can't inject one. No
    auto-prompt: the user clicks it."""
    parts = []
    if dirty:
        parts.append("uncommitted changes aren't in it")
    if drift == "behind":
        parts.append("newer commits aren't in it")
    elif drift == "diverged":
        where = "a detached HEAD" if head_label in ("", "HEAD") else f"branch {head_label}"
        parts.append(f"you're on {where}, not this review's {tip or 'branch'}")
    if not parts:
        return ""
    kind = "diverged" if drift == "diverged" else "refresh"
    msg = "This review is out of date: " + "; ".join(parts) + "."
    return (f'<details class="rv-banner rv-dirty"><summary>⚠ Out of date</summary>'
            f'<div class="rv-banner-body">{html.escape(msg)}'
            f'<button class="rv-regen" data-rv-regen="{kind}">Notify agent</button></div></details>')


def _errors_banner(errors):
    """Amber banner listing the directives that failed as written (malformed, a bad
    range, a range that cuts a statement, an embed with nothing to show) with a
    'Notify agent' button. Returns '' when there are none. This is not a coverage
    check — the one that flagged changed lines no directive showed was dropped
    (highlights, not completeness); a cut statement is flagged for the fragment
    its block shows. main() writes the same list beside the page as
    <stem>-errors.json; the button's fixed prompt points the agent at that file."""
    if not errors:
        return ""
    n = len(errors)
    items = "".join(f"<li>{html.escape(e)}</li>" for e in errors)
    return (f'<details class="rv-banner rv-errors"><summary>⚠ {n} directive error{"s" if n != 1 else ""}</summary>'
            f'<div class="rv-banner-body"><ul class="rv-errors-list">{items}</ul>'
            f'<button class="rv-regen" data-rv-regen="errors">Notify agent</button></div></details>')


def _is_dirty(git, diff_args, path):
    """True if `path` has uncommitted changes that the snapshot under review does
    NOT show — i.e. a committed range (A..B); a base-ref diff already shows the
    working tree, so nothing is hidden there."""
    if not diff_args or ".." not in str(diff_args[0]):
        return False
    return bool(git("status", "--porcelain", "--", path).strip())


def render_package(git, repo, meta, body, slug):
    """Render a review package to (page_html, index, errors)."""
    if meta.get("range"):
        diff_args = [meta["range"]]
        commit_ref = meta["range"].split("..")[-1] or "HEAD"
    elif meta.get("base"):
        # Reject a working-tree (base → working tree) scope: it's volatile, so a
        # comment's anchor drifts as the tree changes. Require a committed range.
        return _scope_error_page(meta, slug,
            "Review scope uses base: (base → working tree), which is rejected — it "
            "reviews the volatile working tree, where comment anchors drift. Use a "
            "committed range: range: A..B.")
    else:
        return _scope_error_page(meta, slug,
            "Review package needs a committed scope: range: A..B.")

    title = meta.get("title") or "Code review"
    index, errors, nav_links = {}, [], []

    # The base of the scope must be a stable anchor; a HEAD-relative base moves
    # with every commit, so the same package silently re-scopes. (The tip may
    # track HEAD — that's how a re-render reflects fixes made during the review.)
    base = _scope_base(meta)
    if base and _is_head_relative(base):
        errors.append(
            f"diff scope base '{base}' is HEAD-relative, so it moves with every commit "
            f"and the package silently re-scopes. Anchor the base to a stable ref "
            f"(a commit SHA, tag, or base branch like origin/main).")

    # Mismatch detection (self-contained git; untracked files ignored and expected).
    # The review is a committed snapshot — still render, but flag with a banner +
    # Regenerate button when the working state has moved past it. No auto-prompt.
    #   dirty    — uncommitted tracked changes
    #   behind   — HEAD has commits past the range tip
    #   diverged — HEAD isn't on the tip's line (likely a different branch)
    # A HEAD-tracking tip can only surface `dirty` (tip == HEAD); the warning below
    # nudges the agent to pin the tip so behind/diverged can be detected too.
    tip = (meta["range"].replace("...", "..").split("..")[-1].strip() or "HEAD")
    if _is_head_relative(tip):
        errors.append(
            f"diff scope tip '{tip}' is HEAD-relative — pin it to a commit SHA or "
            f"branch ref, or the review can't tell newer-commit / branch drift from "
            f"being in sync (only uncommitted changes get flagged).")
    # Dirty is scoped to the files this review covers: uncommitted changes to
    # *other* files don't make this committed range out of date, so they shouldn't
    # raise the banner. (The per-file "● uncommitted" marker is already path-scoped.)
    review_files = [f for f in git("diff", "--name-only", *diff_args).splitlines() if f.strip()]
    dirty = bool(review_files and
                 git("status", "--porcelain", "--untracked-files=no", "--", *review_files).strip())
    drift = None
    head_sha = git("rev-parse", "--verify", "HEAD").strip()
    tip_sha = git("rev-parse", "--verify", tip).strip()
    head_label = git("rev-parse", "--abbrev-ref", "HEAD").strip()
    if head_sha and tip_sha and head_sha != tip_sha:
        if (git("rev-list", "--count", f"HEAD..{tip}").strip() or "0") != "0":
            drift = "diverged"
        elif (git("rev-list", "--count", f"{tip}..HEAD").strip() or "0") != "0":
            drift = "behind"

    main = ['<main>', '__BANNERS__']  # filled with the out-of-date banner below
    mismatch_banner = _mismatch_banner(dirty, drift, head_label, tip)
    main += ['<header class="page-head">', f"<h1>{html.escape(title)}</h1>"]
    scope_label = _scope_label(git, meta)
    if scope_label:
        main.append(f'<div class="scope-prov">Reviewing <code>{html.escape(scope_label)}</code></div>')
    main.append("</header>")
    main.append('<section id="commit" class="card" data-path="(commit message)">')
    main.append('<h2>Commit message</h2>')
    cm = commit_message_html(git, commit_ref, DEFAULT_STRIP_PREFIXES)
    main.append(cm or '<div class="why muted">(no commit message)</div>')
    main.append("</section>")

    # Only `:::code` reads the move marks; one diff serves every block.
    moved = moved_lines(git, diff_args) if ":::code" in body else {}
    # A statement one block cuts is whole when another block of the file shows
    # the rest, so each block is checked against all of them.
    diff_ranges = collections.defaultdict(list)
    for kind, path, lo, hi in filter(None, map(parse_directive, body.splitlines())):
        if kind == "diff" and lo and hi:
            diff_ranges[path].append((int(lo), int(hi)))
    prose = []
    note_n = [0]
    sec_n = [0]

    # Every piece of prose is an addressable region so the reviewer can quote and
    # comment on the agent's reasoning, not just the diff. The note id shifts as
    # prose is added/removed, but the quote (snippet) is the anchor.
    def emit_heading(lines):
        # A bare heading above the cards: no card chrome, but the same .md-render
        # + note path as a card, so the quote affordance still works on it.
        note_n[0] += 1
        body_html = _decorate_headings(md_render("\n".join(lines)), nav_links, sec_n)
        main.append(
            f'<section class="prose-region sec-head" data-path="(note {note_n[0]})">'
            f'<div class="md-render">{body_html}</div></section>')

    def emit_prose_card(lines):
        text = "\n".join(lines).strip()
        if not text:
            return
        note_n[0] += 1
        # Spread long prose into two columns; keep short blurbs single column at a
        # readable measure (.md-render:not(.pkg-prose)).
        prose_cls = 'md-render pkg-prose' if prose_wants_spread(text) else 'md-render'
        body_html = _decorate_headings(md_render(text), nav_links, sec_n)
        main.append(
            f'<section class="card prose-region" data-path="(note {note_n[0]})">'
            f'<div class="{prose_cls}">{body_html}</div></section>')

    def flush_prose(keep_tail=False):
        """Emit the pending prose: headings bare, text runs as cards. With
        keep_tail, the text after the last heading is rendered and returned
        (html, note id) instead of emitted — it becomes the text column of the
        :::code block that follows."""
        segs = split_prose_run(prose)
        prose.clear()
        tail = segs.pop() if keep_tail and segs and segs[-1][0] == "prose" else None
        for kind, lines in segs:
            (emit_heading if kind == "heading" else emit_prose_card)(lines)
        if not tail:
            return "", 0
        note_n[0] += 1
        return md_render("\n".join(tail[1]).strip()), note_n[0]

    for line in body.splitlines():
        directive = parse_directive(line)
        if not directive:
            if _DIRECTIVE_HEAD.match(line.strip()):
                flush_prose()
                main.append(render_bad_directive(line, errors))
            else:
                prose.append(line)
            continue
        kind, path, lo, hi = directive
        # Label blocks by path + range so two blocks of one file are distinct in
        # the TOC, nested (toc-sub) under the section above; a context block
        # carries a glyph so the map keeps change and context apart.
        rng = f" L{lo}-{hi}" if lo and hi else ""
        label = html.escape(path.split("/")[-1] + rng)
        if kind == "diff":
            flush_prose()
            nav_links.append(f'<a class="toc-link toc-sub" href="#{block_anchor(path, lo, hi)}">{label}</a>')
            main.append(render_diff_embed(git, diff_args, repo, path, lo, hi, index, errors, diff_ranges[path]))
        else:
            text_html, tnote = flush_prose(keep_tail=True)
            nav_links.append(
                f'<a class="toc-link toc-sub toc-cv" href="#{block_anchor(path, lo, hi, "code")}">{label}</a>')
            main.append(render_code_embed(git, diff_args, repo, tip, path, lo, hi, text_html, tnote, index, errors, moved))
    flush_prose()
    main.append("</main>")

    # Top banners (sticky): out of date (dirty / behind / diverged) and directives
    # that failed as written. Both are the agent's to fix; neither auto-prompts. There
    # is no coverage check — self-review is about highlights, not completeness, so a
    # changed line no directive shows is flagged only as the rest of a statement a
    # range cut (`_cut_statements`).
    banners = [b for b in (mismatch_banner, _errors_banner(errors)) if b]
    main[main.index('__BANNERS__')] = (
        f'<div class="rv-banners">{"".join(banners)}</div>' if banners else '')

    nav = ['<nav id="toc">',
           f'<div class="toc-head"><span class="toc-title">{html.escape(title)}</span>'
           '<button class="navhide" onclick="setNav(\'hidden\')" title="Hide sidebar">&#10094;</button></div>',
           '<a class="toc-link top" href="#commit">Commit message</a>'] + nav_links + ['</nav>']

    page = TEMPLATE.replace("__TITLE__", html.escape(title)) \
                   .replace("__SLUG__", html.escape(slug)) \
                   .replace("__NAV__", "\n".join(nav)) \
                   .replace("__MAIN__", "\n".join(main))
    return page, index, errors


def build_page(git, diff_args, ann, commit_ref, strip_prefixes, title, slug, repo):
    nstat = numstat(git, diff_args)
    if not nstat:
        sys.exit("error: the diff is empty (nothing to review). Check --base/--range.")
    # Re-anchoring index: {path: {"old"|"new": {normalized_snippet: [line, ...]}}}.
    # Lets a regen relocate existing comments by matching the line's text.
    index = {}
    diff_files = list(nstat.keys())
    binaries = [p for p in diff_files if nstat[p] == ("-", "-")]
    text_files = [p for p in diff_files if p not in binaries]

    file_specs = {f["path"]: f for f in ann.get("files", [])}
    categories = ann.get("categories", {})  # ordered dict: key -> label
    cat_color = {k: CAT_PALETTE[i % len(CAT_PALETTE)] for i, k in enumerate(categories)}

    ordered, seen = [], set()
    for f in ann.get("files", []):
        p = f["path"]
        if p in nstat and p not in binaries and p not in seen:
            ordered.append(p); seen.add(p)
    for p in text_files:
        if p not in seen:
            ordered.append(p); seen.add(p)

    def cat_of(p):
        return file_specs.get(p, {}).get("category")

    groups = []  # (label_or_None, [paths])
    for key, label in categories.items():
        paths = [p for p in ordered if cat_of(p) == key]
        if paths:
            groups.append((label, paths))
    leftover = [p for p in ordered if cat_of(p) not in categories]
    if leftover:
        groups.append((ann.get("other_label", "Other changes") if categories else None, leftover))

    # ---- nav ----
    nav = ['<nav id="toc">',
           f'<div class="toc-head"><span class="toc-title">{html.escape(ann.get("nav_title", title))}</span>'
           '<button class="navhide" onclick="setNav(\'hidden\')" title="Hide sidebar">&#10094;</button></div>',
           '<a class="toc-link top" href="#commit">Commit message</a>']
    for label, paths in groups:
        if label:
            nav.append(f'<div class="toc-group">{html.escape(label)}</div>')
        for p in paths:
            anchor = anchor_for(p)
            nav.append(f'<a class="toc-link" href="#{anchor}">{html.escape(p.split("/")[-1])}</a>')
    if binaries:
        nav.append('<div class="toc-group">Binary / non-text</div>')
        nav.append(f'<a class="toc-link" href="#binaries">{len(binaries)} file(s)</a>')
    nav.append("</nav>")

    # ---- main ----
    total_add = sum(int(a) for a, d in nstat.values() if a.isdigit())
    total_del = sum(int(d) for a, d in nstat.values() if d.isdigit())
    subtitle = ann.get("subtitle_html") or (
        f"{len(text_files)} text file(s) · <span class='add-t'>+{total_add}</span> / "
        f"<span class='del-t'>-{total_del}</span> lines"
        + (f" · {len(binaries)} binary file(s)" if binaries else ""))
    main = ['<main>', '<header class="page-head">',
            f"<h1>{html.escape(title)}</h1>", f'<p class="sub">{subtitle}</p>']
    if ann.get("intro_html"):
        main.append(f'<p class="hint">{ann["intro_html"]}</p>')
    main.append("</header>")

    main.append('<section id="commit" class="card">')
    main.append('<h2>Commit message</h2>')
    cm = commit_message_html(git, commit_ref, strip_prefixes)
    main.append(cm or '<div class="why muted">(no commit message)</div>')
    main.append("</section>")

    for label, paths in groups:
        for p in paths:
            spec = file_specs.get(p, {})
            add, dele = nstat.get(p, ("?", "?"))
            lang = lang_for(p)
            hunks = split_hunks(git("diff", *diff_args, "--", p))
            main.append(f'<section id="{anchor_for(p)}" class="card file" data-path="{html.escape(p)}">')
            badge = ""
            key = spec.get("category")
            if key and key in cat_color:
                bg, fg, bd = cat_color[key]
                badge = (f'<span class="cat" style="background:{bg};color:{fg};border-color:{bd}">'
                         f'{html.escape(categories[key])}</span><br>')
            main.append(
                f'<h2>{badge}<code>{html.escape(p)}</code> '
                f'<span class="stat"><span class="add-t">+{add}</span> <span class="del-t">-{dele}</span></span></h2>')
            if spec.get("why_html"):
                main.append(f'<div class="why"><b>Why.</b> {spec["why_html"]}</div>')
            if is_markdown_path(p) and md_available():
                # Same changed-block preview as package embeds; no source-line index.
                shown = render_markdown_diff(git, diff_args, repo, p)
                main.append(shown or '<div class="why muted">(no rendered change in this diff scope)</div>')
            elif not hunks:
                main.append('<div class="why muted">(no textual hunks)</div>')
            else:
                seeds = hunk_seeds(git, diff_args, repo, p, lang)
                for h in hunks:
                    for note in notes_for(h, spec.get("hunks", [])):
                        main.append(f'<div class="hunknote">{note}</div>')
                    header, recs = parse_hunk(h, lang, seeds)
                    fidx = index.setdefault(p, {"old": {}, "new": {}})
                    for kind, old, new, code in recs:
                        if kind == "meta":
                            continue
                        txt = _norm_snip(code)
                        if not txt:
                            continue
                        if old is not None:
                            fidx["old"].setdefault(txt, []).append(str(old))
                        if new is not None:
                            fidx["new"].setdefault(txt, []).append(str(new))
                    main.append(f'<div class="diff">{render_split(header, recs)}</div>')
            main.append("</section>")

    if binaries:
        main.append('<section id="binaries" class="card">')
        main.append('<h2>Binary / non-text files</h2>')
        if ann.get("binary_note_html"):
            main.append(f'<div class="why">{ann["binary_note_html"]}</div>')
        main.append('<ul class="bins">')
        for b in sorted(binaries):
            main.append(f'<li><code>{html.escape(b)}</code></li>')
        main.append("</ul></section>")
    main.append("</main>")

    page = TEMPLATE.replace("__TITLE__", html.escape(title)) \
                   .replace("__SLUG__", html.escape(slug)) \
                   .replace("__NAV__", "\n".join(nav)) \
                   .replace("__MAIN__", "\n".join(main))
    return page, index


def anchor_for(path):
    return re.sub(r"[^A-Za-z0-9]+", "-", path).strip("-")


def block_anchor(path, lo, hi, kind="diff"):
    """A unique id per embed — the path slug plus its line range, and the kind
    for a :::code block — so two blocks of the same file get distinct anchors
    (the nav links to each)."""
    a = anchor_for(path)
    if lo and hi:
        a = f"{a}-L{lo}-{hi}"
    return a if kind == "diff" else f"{a}-{kind}"


_HEADING_LINE = re.compile(r"^ {0,3}#{1,6}\s")
_FENCE_LINE = re.compile(r"^ {0,3}(`{3,}|~{3,})")


def split_prose_run(lines):
    """Split a prose run into segments: ("heading", [line]) for each markdown
    heading and ("prose", [lines]) for the text between. Headings render above
    the cards — they are structure, not card content — and the text after the
    last heading is what a following :::code block takes as its text column.
    Fenced code is left alone, so a `# comment` inside it is not a heading."""
    segs, cur, in_fence = [], [], False
    for line in lines:
        if _FENCE_LINE.match(line):
            in_fence = not in_fence
        if not in_fence and _HEADING_LINE.match(line):
            if any(l.strip() for l in cur):
                segs.append(("prose", cur))
            cur = []
            segs.append(("heading", [line]))
        else:
            cur.append(line)
    if any(l.strip() for l in cur):
        segs.append(("prose", cur))
    return segs


_HEADING_RE = re.compile(r'<h([1-6])((?:\s[^>]*)?)>(.*?)</h\1>', re.S)
_DECISION_RE = re.compile(r'^\[(unconfirmed|confirmed)\]\s+(?=Decision:\s*\S)')


def _decorate_headings(html_out, nav_links, sec_n):
    """Give rendered-prose headings stable ids and add them to the TOC in order,
    so the package's section structure (not just its diff blocks) is navigable."""
    def repl(m):
        level, attrs, inner = m.group(1), m.group(2), m.group(3)
        if "id=" in attrs:
            return m.group(0)
        sec_n[0] += 1
        sid = f"sec-{sec_n[0]}"
        cls = "toc-link" if level == "2" else "toc-link toc-sub"
        decision = _DECISION_RE.match(inner)
        state_attrs = ""
        if decision:
            # Only the bracketed state becomes a status mark. Keep the authored
            # heading words and inline markup, so quoted headings stay anchored
            # when the user settles (or reopens) the decision.
            inner = inner[decision.end():]
            state = decision[1]
            decision_cls = f"rv-decision rv-decision-{state}"
            cls += f" {decision_cls}"
            label = html.unescape(re.sub(r"<[^>]+>", "", inner)).strip()
            accessible = html.escape(f"{label} — {state}", quote=True)
            state_attrs = f' aria-label="{accessible}"'
            attrs += f' class="{decision_cls}"{state_attrs}'
        label = re.sub(r"<[^>]+>", "", inner).strip()
        nav_links.append(f'<a class="{cls}" href="#{sid}"{state_attrs}>{label}</a>')
        return f'<h{level}{attrs} id="{sid}">{inner}</h{level}>'
    return _HEADING_RE.sub(repl, html_out)


def _norm_snip(s):
    # The anchor snippet is a diff line's *text*; normalize away tags and
    # whitespace so re-anchoring survives reindentation. Must match how the
    # viewer captures it (cell textContent, trimmed) after the same collapse.
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return " ".join(s.split())


_TAG_RE = re.compile(r"<[^>]+>")
_DROP_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1>", re.S | re.I)


def _visible_text(html_str):
    """Plain visible text of a rendered page — for region/quote re-anchoring."""
    s = _DROP_RE.sub(" ", html_str or "")
    s = _TAG_RE.sub(" ", s)
    return " ".join(html.unescape(s).split())


# The words a markdown card's diff removed (html_word_diff): only that diff
# puts <del> on the page, markdown's own strikethrough being <s>.
_DEL_RE = re.compile(r"<del>.*?</del>", re.S)


def _page_texts(page):
    """The page's text as shown, and as the files now read: an edit on a
    markdown card quotes its block without the words git removed."""
    return [_visible_text(page), _visible_text(_DEL_RE.sub("", page))]


def _fuzzy_reanchor(line_text, snip, old_line, window=3, threshold=0.6):
    """An in-place edit (same spot, reworded line) leaves no exact snippet match,
    but the line is still there. Compare `snip` to the text now within +/- window
    of the anchored line; return (line, text) of the best match if it clears
    `threshold`, else None. Deliberately conservative — only near the old line, so
    a reworded comment re-anchors without risking a jump to an unrelated match."""
    try:
        anchor = int(old_line)
    except (TypeError, ValueError):
        return None  # no numeric line to localize around -> can't fuzzy-match safely
    if not line_text or not snip:
        return None
    best = None  # ((ratio, -distance), line, text)
    for L, text in line_text.items():
        try:
            ln = int(L)
        except (TypeError, ValueError):
            continue
        if abs(ln - anchor) > window:
            continue
        r = difflib.SequenceMatcher(a=snip, b=text, autojunk=False).ratio()
        key = (r, -abs(ln - anchor))
        if best is None or key > best[0]:
            best = (key, ln, text)
    if best and best[0][0] >= threshold:
        return best[1], best[2]
    return None


def _journal_repoints(comments_path):
    """The agent's repoints, per thread id: the `anchor` fields of its journal
    events (<stem>-agent.jsonl beside the store), a later event over an earlier
    one, as every reader of the pair merges them. A torn or foreign line is
    skipped, and a missing journal has none."""
    path = comments_path.with_name(
        re.sub(r"-comments\.json$", "-agent.jsonl", comments_path.name))
    repoints = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, ValueError):
        return repoints
    for line in lines:
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if (isinstance(event, dict) and isinstance(event.get("thread"), str)
                and isinstance(event.get("anchor"), dict)):
            repoints.setdefault(event["thread"], {}).update(event["anchor"])
    return repoints


def reanchor_comments(comments_path, index, page_text=""):
    """Re-verdict every existing comment's anchor against the new render.

    Deterministic, generator-owned. A *code* anchor (file + side + line) matches
    its stored snippet within the same file+side: same line -> ok; found
    elsewhere -> moved (line updated to the nearest occurrence); not found ->
    lost. A *region* anchor (a quoted selection in prose / commit message /
    markdown preview, with no side/line) is ok while its quote still appears on
    the page, else lost. `page_text` is the page's text, or a list of its
    readings (_page_texts): the quote is ok in any one of them. The viewer
    renders this verdict; the agent only has to act on `lost` (and on lines it
    rewrote).

    The anchor judged is the one the thread's readers see: the store's, with the
    agent's repoints from the journal over it. The agent answers `lost` by
    appending a repoint there, and the store keeps the old quote until a
    verdict moves it, so judging the store's alone would leave a repointed
    thread lost for good.

    The verdicts are EMITTED, not applied: they land beside the store as
    <stem>-reanchor.json and the host applies them under its store lock, then
    removes the file. The renderer never writes the comments store — the host
    is its only writer, so a render can't silently revert a store write that
    happened mid-render (the lost-update race this replaced)."""
    if not comments_path.exists():
        return
    try:
        store = json.loads(comments_path.read_text(encoding="utf-8"))
    except Exception:
        return
    # Quotes are matched with every space taken out. The page's text here has a
    # space wherever a tag stood (_visible_text), and the viewer's quote, read
    # from the DOM, has none where inline markup meets a letter or a mark
    # (`<strong>blocked</strong>:`, `<del>reply</del><ins>Say</ins>`).
    texts = page_text if isinstance(page_text, (list, tuple)) else [page_text or ""]
    page_bares = ["".join((t or "").split()) for t in texts]
    # Inverse of the snippet->lines index (line -> normalized text, per file+side),
    # so the fuzzy fallback can ask "what's at/near the anchored line now?" when the
    # exact snippet is gone because the line was edited in place.
    line_text = {}
    for path, sides in index.items():
        for side_key, snips in (sides or {}).items():
            m = line_text.setdefault(path, {}).setdefault(side_key, {})
            for s, ls in (snips or {}).items():
                for L in ls:
                    m[str(L)] = s
    repoints = _journal_repoints(comments_path)
    mutations = []
    for t in store.get("threads", []) or []:
        a = {**(t.get("anchor") or {}), **repoints.get(t.get("id"), {})}
        snip = " ".join(str(a.get("snippet", "")).split())
        side = a.get("side")
        old_line = str(a.get("line")) if a.get("line") is not None else ""
        if not snip:
            status = "lost"
        elif side and a.get("line") is not None:
            # code anchor: match the snippet within the same file + side, by line.
            lines = (index.get(a.get("path"), {}).get(side, {}) or {}).get(snip, [])
            if old_line and old_line in lines:
                status = "ok"
            elif lines:
                try:
                    target = min(lines, key=lambda L: abs(int(L) - int(old_line or 0)))
                except ValueError:
                    target = lines[0]
                a["line"] = str(target)
                status = "moved"
            else:
                # Exact snippet gone: maybe the line was edited in place. Compare to
                # the text now at/near the anchored line; a close match is the same
                # comment reworded -> re-anchor and adopt the new text (so the next
                # regen matches exactly). Only lost if nothing nearby resembles it.
                cand = _fuzzy_reanchor(
                    line_text.get(a.get("path"), {}).get(side, {}), snip, old_line)
                if cand:
                    a["line"], a["snippet"] = str(cand[0]), cand[1]
                    status = "moved"
                else:
                    status = "lost"
        else:
            # region/quote anchor: ok while its quote still appears on the page.
            # When a context (the enclosing line/paragraph) was stored — because the
            # snippet alone is ambiguous — key off the context, so a stray match of
            # a short snippet elsewhere can't read as ok once the real spot moved.
            target = "".join((str(a.get("context", "")).strip() or snip).split())
            status = "ok" if (target and any(target in bare for bare in page_bares)) else "lost"
        mutations.append({"id": t.get("id"), "anchor": a, "anchor_status": status})
    out = comments_path.with_name(
        re.sub(r"-comments\.json$", "-reanchor.json", comments_path.name))
    # ensure_ascii=False keeps UTF-8 (—, →, …) intact, matching the host's
    # JSON.stringify writes so nothing flips representation between regens.
    out.write_text(json.dumps({"threads": mutations}, indent=2, ensure_ascii=False) + "\n",
                   encoding="utf-8")


TEMPLATE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root{
  --bg:#ffffff;--panel:#ffffff;--canvas:#dadde1;--border:#d1d9e0;--fg:#1f2328;--muted:#59636e;
  --link:#0969da;--code-bg:#eff1f3;
  --add-bg:#e6ffec;--add-ln:#ccffd8;--del-bg:#ffebe9;--del-ln:#ffd7d5;--mv-bg:#f5f0ff;--mv-ln:#e8dcff;
  --hh-bg:#ddf4ff;--hh-fg:#0550ae;--empty:#f6f8fa;
  --t-com:#6e7781;--t-str:#0a3069;--t-kw:#cf222e;--t-num:#0550ae;--t-dec:#8250df;--t-fn:#8250df;
}
*{box-sizing:border-box}
html{scroll-padding-top:8px}
body{margin:0;background:var(--canvas);color:var(--fg);
font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
code{background:var(--code-bg);padding:.5px 5px;border-radius:5px;
font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
.layout{display:flex;align-items:flex-start}
#toc{position:sticky;top:0;height:100vh;overflow:auto;width:300px;min-width:300px;background:var(--panel);
border-right:1px solid var(--border);padding:8px 12px 16px}
.toc-head{display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;
background:var(--panel);padding:8px 6px 8px;border-bottom:1px solid var(--border);margin-bottom:6px}
.toc-title{font-weight:700;font-size:15px}
.navhide{border:1px solid var(--border);background:#fff;color:var(--muted);border-radius:6px;
cursor:pointer;font-size:12px;padding:2px 8px}
.navhide:hover{background:var(--canvas)}
.toc-group{margin:14px 6px 4px;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.06em}
.toc-link{display:block;padding:4px 8px;border-radius:6px;color:var(--fg);font-size:12.5px;
white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.toc-link:hover{background:var(--canvas);text-decoration:none}
.toc-link.top{font-weight:600;margin-bottom:4px}
.toc-link.toc-sub{padding-left:20px;font-size:11.5px;color:var(--muted)}
.toc-link.toc-sub:hover{color:var(--fg)}
/* A :::code (context) block in the outline carries a quiet glyph, so the map keeps
   change and context apart. */
.toc-link.toc-cv::before{content:"\\2261";display:inline-block;width:13px;margin-left:-13px;opacity:.55}
#navshow{position:fixed;top:12px;left:12px;z-index:50;display:none;border:1px solid var(--border);
background:#fff;color:var(--fg);border-radius:8px;cursor:pointer;font-size:15px;padding:6px 11px;
box-shadow:0 1px 4px rgba(31,35,40,.12)}
#navshow:hover{background:var(--canvas)}
main{flex:1;max-width:1500px;margin:0 auto;padding:24px 28px 140px;width:100%}
body[data-nav="hidden"] #toc{display:none}
body[data-nav="hidden"] #navshow{display:block}
body[data-nav="hidden"] main{max-width:none;padding-left:60px}
.page-head h1{font-size:21px;margin:0 0 6px}
.page-head .sub{margin:0 0 10px}
.page-head .hint{color:var(--muted);margin:8px 0 0;columns:2 46ch;column-gap:36px}
.rv-banners{position:sticky;top:0;z-index:100;display:flex;flex-direction:column;gap:8px;margin:0 0 18px}
/* Full-page scope-error banner (its own page — not collapsible). */
.rv-dirty-banner{background:#cf222e;color:#fff;font-size:14px;font-weight:600;
padding:12px 16px;border-radius:8px;margin:0;box-shadow:0 2px 10px rgba(207,34,46,.4);
display:flex;align-items:center;gap:14px;flex-wrap:wrap}
/* Stacked status banners — collapsible (<details>): a slim coloured peek by default
   (the summary) so they don't eat reading space; click to expand the message +
   Notify button. Re-renders keep the compact peek. */
.rv-banner{border-radius:8px;color:#fff;overflow:hidden}
.rv-banner>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;
padding:7px 14px;font:600 13px/1.2 inherit;user-select:none}
.rv-banner>summary::-webkit-details-marker{display:none}
.rv-banner>summary::after{content:"▸";margin-left:auto;transition:transform .15s ease;opacity:.85}
.rv-banner[open]>summary::after{transform:rotate(90deg)}
.rv-banner-body{display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:2px 14px 12px;font-size:13px;font-weight:600}
.rv-dirty{background:#cf222e;box-shadow:0 2px 10px rgba(207,34,46,.4)}
.rv-errors{background:#9a6700;box-shadow:0 2px 10px rgba(154,103,0,.4)}
.rv-errors .rv-regen{color:#7a5200}
.rv-errors .rv-regen:hover{background:#fff3c4}
.rv-errors-list{flex:1 1 260px;margin:0;padding:0 0 0 18px;font-weight:500;line-height:1.45}
.rv-errors-list li{overflow-wrap:anywhere}
.rv-regen{margin-left:auto;background:#fff;color:#b3252f;border:0;border-radius:6px;
padding:6px 12px;font:600 13px/1.1 inherit;cursor:pointer;white-space:nowrap}
.rv-regen:hover{background:#ffe9ea}
.rv-waiting{color:var(--muted);font-size:13px;margin:0 0 18px}
.card{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:16px 18px;margin:18px 0;
box-shadow:0 1px 0 rgba(31,35,40,.04)}
.card h2{font-size:15px;margin:0 0 10px;line-height:1.45}
.file h2 code{font-size:13px}
.cat{display:inline-block;font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;
padding:2px 8px;border-radius:999px;margin-bottom:6px;border:1px solid transparent}
.stat{font-family:ui-monospace,monospace;font-size:12px;margin-left:6px}
.scope-prov{color:var(--muted);font-size:12px;margin:0 0 8px}
.scope-prov code{font-family:ui-monospace,monospace}
.dirty{color:#9a6700;font-size:11px;font-weight:600;margin-left:8px}
.add-t{color:#1a7f37;font-weight:600}.del-t{color:#cf222e;font-weight:600}
.why{background:var(--canvas);border:1px solid var(--border);border-left:3px solid var(--link);
border-radius:6px;padding:9px 14px;margin:8px 0 12px;columns:2 44ch;column-gap:32px}
.why.muted{color:var(--muted);border-left-color:var(--border);columns:auto}
.commit-subject{font-size:14.5px;margin:0 0 10px;font-family:ui-monospace,monospace}
.commit-body{columns:2 48ch;column-gap:36px;column-rule:1px solid var(--border);
background:var(--canvas);border:1px solid var(--border);border-radius:6px;padding:12px 16px}
.commit-body p{margin:0 0 10px;break-inside:avoid}
.commit-body p:last-child{margin-bottom:0}
/* Package prose: only the flowing text (paragraphs, lists) is columnized, so long
   lines wrap to a readable measure instead of spanning the whole wide viewer.
   Everything that isn't normal prose — every heading, plus code blocks and tables —
   spans the full width, so a title-like or non-text block is never sliced into a
   narrow column. (Trade-off: very short sections then read as small two-column
   blocks between full-width heads.) */
.pkg-prose{padding:2px 0 0;columns:2 46ch;column-gap:36px;column-rule:1px solid var(--border)}
.pkg-prose h1,.pkg-prose h2,.pkg-prose h3,.pkg-prose h4,.pkg-prose h5,.pkg-prose h6,
.pkg-prose pre,.pkg-prose table{column-span:all}
.pkg-prose p,.pkg-prose li{break-inside:avoid}
.prose-region .md-render>:first-child{margin-top:0}
.prose-region .md-render>:last-child{margin-bottom:0}
/* Section headings sit above the cards: they are structure, not card content. The
   wrapper keeps a card's quote affordance (.md-render + a note path) without its chrome. */
.sec-head .md-render{padding:0 2px;max-width:none}
.sec-head .md-render h1,.sec-head .md-render h2,.sec-head .md-render h3,
.sec-head .md-render h4,.sec-head .md-render h5,.sec-head .md-render h6{border:0;padding:0;margin:30px 0 2px;line-height:1.35}
.sec-head .md-render h1{font-size:19px}
.sec-head .md-render h2{font-size:17px}
.sec-head .md-render h3,.sec-head .md-render h4,.sec-head .md-render h5,.sec-head .md-render h6{font-size:15px}
.sec-head+.card{margin-top:8px}
/* A decision keeps its wording and geometry when its authored marker changes.
   CSS supplies the status glyph so it never becomes part of a quoted anchor. */
.rv-decision{--decision-bg:#fff4ce;--decision-fg:#694d00;--decision-border:#bf8700}
.rv-decision-confirmed{--decision-bg:#dafbe1;--decision-fg:#116329;--decision-border:#2da44e}
.rv-decision::before{content:"○";display:inline-block;width:1.15em;margin-right:.35em;
text-align:center;font-weight:700}
.rv-decision-confirmed::before{content:"✓"}
.toc-link.rv-decision{border-left:3px solid var(--decision-border);padding-left:5px;
font-weight:600;white-space:normal;background:var(--decision-bg);color:var(--decision-fg)}
.toc-link.toc-sub.rv-decision{padding-left:17px}
.prose-region .md-render .rv-decision{border:0;border-left:4px solid var(--decision-border);
border-radius:5px;padding:9px 12px;background:var(--decision-bg);color:var(--decision-fg)}
/* Context block (:::code): the agent's text where the old side would be, the unchanged
   code in the new side's column. 50% | 48px + rest reproduces the split table's columns
   exactly (code width = W/2 - 48 on both), so code is one width page-wide. overflow:clip
   rounds the corners without becoming the sticky text's scrollport. */
.cv{display:grid;grid-template-columns:50% minmax(0,1fr);border:1px solid var(--border);
border-radius:6px;overflow:clip;margin:6px 0 2px;background:#fff}
.cv-text{padding:8px 16px 10px;align-self:start;position:sticky;top:8px}
.cv-text .md-render{padding:0;max-width:60ch}
.cv-text .md-render>:first-child{margin-top:0}
.cv-empty{background:var(--empty)}
.cv-code{border-left:1px solid var(--border);min-width:0}
/* The computed pill: `unchanged`, or amber with the count when the slice overlaps the diff;
   lines that only moved get their own pill naming where they came from. */
.cv-tag{font-size:10.5px;font-weight:600;line-height:1;letter-spacing:.04em;text-transform:uppercase;
padding:3px 7px;border-radius:999px;border:1px solid var(--border);color:var(--muted);
background:var(--empty);margin-left:8px;vertical-align:middle}
.cv-tag.warn{color:#7d4e00;background:#fff8c5;border-color:#f5e08a}
/* Paths are case-sensitive, so the moved pill keeps their case. */
.cv-tag.mv{text-transform:none;letter-spacing:0;color:#6639ba;background:var(--mv-bg);border-color:#d8c7fb}
.hunknote{background:#ddf4ff;border:1px solid #b6e3ff;border-radius:6px;padding:7px 13px;margin:12px 0 0;
font-size:12.5px;color:#0a3069;columns:2 44ch;column-gap:32px}
.hunknote code{background:#cdeafc}
.diff{border:1px solid var(--border);border-radius:6px;overflow:hidden;margin:6px 0 2px;background:#fff}
.diff table,.cv-code table{width:100%;border-collapse:collapse;table-layout:fixed;
font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.diff col.gutter,.cv-code col.gutter{width:48px}
.diff td,.cv-code td{vertical-align:top}
.diff .ln,.cv-code .ln{width:48px;min-width:48px;text-align:right;padding:0 8px;color:var(--muted);
user-select:none;background:var(--canvas);border-right:1px solid var(--border)}
/* A wrapped line's later rows start at --hang columns (wrap_hang), not at the cell's
   edge, and never past the middle of the column, so a deep line keeps room to wrap in.
   `hanging` leaves the first row at the edge, where its tabs measure from. */
.diff .code,.cv-code .code{padding:0 10px;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;
tab-size:8;text-indent:min(calc(var(--hang,0)*1ch),50%) hanging}
.diff tr.hh td{background:var(--hh-bg);color:var(--hh-fg)}
.diff tr.hh .ln{background:var(--hh-bg);color:var(--hh-fg);border-right-color:#b6e3ff}
.diff tr.meta td,.cv-code tr.meta td{background:var(--canvas);color:var(--muted)}
.d-split .code.add,.d-code .code.add{background:var(--add-bg)}
.d-split .ln.add,.d-code .ln.add{background:var(--add-ln)}
.d-code .code.mv{background:var(--mv-bg)}
.d-code .ln.mv{background:var(--mv-ln)}
.d-split .code.del{background:var(--del-bg)}
.d-split .ln.del{background:var(--del-ln)}
.d-split .code.empty,.d-split .ln.empty,.d-code .ln.empty{background:var(--empty)}
.d-split .code.del,.d-split .ln.del{border-right:1px solid var(--border)}
.d-split[data-select-side=old] td.code:not([data-side=old]),
.d-split[data-select-side=new] td.code:not([data-side=new]){user-select:none}
/* rendered ("preview") markdown diff */
.md-render{padding:6px 16px 16px;font-size:14px;line-height:1.65}
/* Rendered markdown file previews read as prose, so cap the measure at a
   readable line length (the package prose is excluded — it's already two-column). */
.md-render:not(.pkg-prose){max-width:72ch}
.md-render h1,.md-render h2,.md-render h3{border-bottom:1px solid var(--border);padding-bottom:.25em;margin:1.1em 0 .5em}
.md-render pre{background:var(--canvas);padding:10px 12px;border-radius:6px;overflow:auto}
.md-render code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:90%}
.md-render pre code{font-size:100%}
.md-render table{border-collapse:collapse}
.md-render td,.md-render th{border:1px solid var(--border);padding:4px 8px}
.md-render ins,.md-render ins *{background:var(--add-bg);text-decoration:none;box-shadow:0 0 0 1px var(--add-ln) inset}
.md-render del,.md-render del *{background:var(--del-bg);text-decoration:line-through;box-shadow:0 0 0 1px var(--del-ln) inset}
.md-hh{background:var(--hh-bg);color:var(--hh-fg);padding:0 10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.c-com{color:var(--t-com);font-style:italic}
.c-str{color:var(--t-str)}
.c-kw{color:var(--t-kw)}
.c-num{color:var(--t-num)}
.c-dec{color:var(--t-dec)}
.c-fn{color:var(--t-fn)}
.bins{margin:8px 0 0;padding-left:18px}
.bins li{margin:2px 0;font-size:12px;list-style:square}
.bins code{font-size:11.5px}
/* A narrow page (a window made narrow, or the middle column of AgentTerm's three, with
   the terminal either side): one column of everything. The outline is not beside the
   page; its button opens it over the page (setNav, body.nav-over). The button is at the
   page's head and scrolls away with it: fixed, it lay over the words at the page's left
   edge all the way down. (AgentTerm's three columns have the outline in their own bar.) */
@media(max-width:900px){
#toc{display:none}
#navshow{display:block;position:absolute;top:14px;left:14px;padding:2px 9px}
.page-head h1{padding-left:44px}
body.nav-over #toc{display:block;position:fixed;top:0;left:0;z-index:60;width:min(300px,86vw);
min-width:0;box-shadow:0 0 0 100vmax rgba(31,35,40,.28),4px 0 18px rgba(31,35,40,.18)}
body.nav-over #navshow{display:none}
main,body[data-nav="hidden"] main{padding:16px 14px 140px}
/* A diff with the old lines of a change over its new ones, each line under one number
   (its own side's; an unchanged line's new one). The table's rows are groups of cells
   here (render_split): a row's cells go one under the other, and a change's are put in
   order by side, then by row. What is inserted after a row (a comment's composer, a
   thread) carries the row's side and place, and follows it. */
.d-split,.d-split tbody{display:block}
.d-split colgroup{display:none}
.d-split tbody{display:grid;grid-template-columns:48px minmax(0,1fr)}
.d-split tr{display:contents}
.d-split td{display:block;min-width:0}
.d-split td[colspan]{grid-column:1/-1}
.d-split td.empty,.d-split td.ctx[data-side=old]{display:none}
.d-split .code.del{border-right:0}
.d-split tbody.chg td[data-side=old],.d-split tbody.chg tr[data-side=old]>td{order:var(--o,0)}
.d-split tbody.chg td[data-side=new],.d-split tbody.chg tr[data-side=new]>td{order:calc(var(--o,0) + 100000)}
/* A context block: the agent's text over the code it is about. */
.cv{grid-template-columns:minmax(0,1fr)}
.cv-text{position:static}
.cv-empty{display:none}
.cv-code{border-left:0;border-top:1px solid var(--border)}
}
</style></head>
<body data-nav="shown" data-review="__SLUG__">
<button id="navshow" onclick="setNav('shown')" title="Show sidebar">&#9776;</button>
<div class="layout">
__NAV__
__MAIN__
</div>
<script>
// A narrow page has no room beside it (the stylesheet's last block): the outline is
// opened over the page and goes at the next press, on a link of it or anywhere else.
var NARROW=window.matchMedia('(max-width:900px)');
function setNav(s){
  if(NARROW.matches){document.body.classList.toggle('nav-over',s==='shown');return}
  document.body.dataset.nav=s;
  try{localStorage.setItem('selfReviewNav',s)}catch(e){}
}
document.body.dataset.nav=localStorage.getItem('selfReviewNav')||'shown';
NARROW.addEventListener('change',function(){document.body.classList.remove('nav-over')});
document.addEventListener('click',function(e){
  if(!document.body.classList.contains('nav-over'))return;
  var t=e.target;
  if(t.closest&&t.closest('#navshow'))return;
  if(!(t.closest&&t.closest('#toc'))||t.closest('a'))document.body.classList.remove('nav-over');
});
// A split diff's rows interleave its sides, so a drag down one column would take
// in the other's lines. A press on code picks that side, and the other side's
// code is unselectable until the next press.
document.addEventListener('mousedown',function(e){
  var cell=e.target.closest&&e.target.closest('.d-split td.code[data-side]');
  document.querySelectorAll('.d-split').forEach(function(t){
    if(cell)t.dataset.selectSide=cell.dataset.side;else delete t.dataset.selectSide;
  });
});
</script>
</body></html>
"""


def check_page(path):
    """Validate that a generated page carries the anchoring markup the review host
    needs (see PROTOCOL.md). Lets you change/replace the generator and confirm the
    output still conforms before handing it to the user. Returns a process code."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except Exception as e:
        print(f"FAIL: cannot read {path}: {e}")
        return 1
    tags = re.findall(r"<[a-zA-Z][^>]*>", text)
    body_ok = any("data-review=" in t for t in tags if t.lower().startswith("<body"))
    sections = [t for t in tags if t.lower().startswith("<section") and "data-path=" in t]
    cells = [t for t in tags if "data-side=" in t and "data-line=" in t]
    checks = [
        (body_ok, "<body data-review> opt-in marker"),
        (len(sections) > 0, f"<section data-path> per file ({len(sections)} found)"),
        (len(cells) > 0, f"cells with data-side + data-line ({len(cells)} found)"),
    ]
    for ok, label in checks:
        print(f"  {'ok  ' if ok else 'FAIL'} {label}")
    passed = all(ok for ok, _ in checks)
    print(f"{'PASS' if passed else 'FAIL'}: {path} "
          f"{'conforms to the review anchoring contract' if passed else 'is missing required anchoring markup (see PROTOCOL.md)'}")
    return 0 if passed else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description="Generate a self-contained HTML review page from a git diff.")
    ap.add_argument("--out", help="output .html path "
                    "(default: <git-common-dir>/review/<branch>/<branch>.html)")
    ap.add_argument("--annotations", help="JSON annotations file (per-file/per-hunk notes, categories, title)")
    ap.add_argument("--base", help="diff this ref against the working tree (e.g. origin/develop, main)")
    ap.add_argument("--range", dest="range_", help="diff a commit range instead, e.g. A..B")
    ap.add_argument("--commit", help="ref whose commit message to show (default: HEAD)")
    ap.add_argument("--title", help="page title (overrides annotations.title)")
    ap.add_argument("--strip-prefixes", help="comma-separated commit trailer line prefixes to drop")
    ap.add_argument("--where", action="store_true",
                    help="print the resolved output .html path and exit (no generation). "
                         "The comment store is <that path with .html -> -comments.json>.")
    ap.add_argument("--check", metavar="PAGE",
                    help="validate that PAGE conforms to the review anchoring contract "
                         "(see PROTOCOL.md), then exit. Use after changing the generator.")
    ap.add_argument("package", nargs="?",
                    help="path to a review package (markdown: frontmatter + :::diff / :::code directives). "
                         "When given, renders the package model (see authoring.md).")
    args = ap.parse_args(argv)

    if args.check:
        sys.exit(check_page(args.check))

    repo = repo_root()
    git = make_git(repo)

    if args.where:
        # The agent authors the package next to the output, as <stem>.md.
        out = Path(args.out).resolve() if args.out else default_out_path(git, repo)
        print(out.with_suffix(".md"))
        return

    errors = []
    if args.package:
        # Package model (the agent-authored markdown package — see authoring.md).
        pkg = Path(args.package).resolve()
        meta, body = parse_frontmatter(pkg.read_text(encoding="utf-8"))
        out = pkg.with_suffix(".html")
        page, index, errors = render_package(git, repo, meta, body, out.stem)
    else:
        # Legacy annotations model.
        ann = {}
        if args.annotations:
            ann = json.loads(Path(args.annotations).read_text(encoding="utf-8"))
        if args.range_:
            diff_args = [args.range_]
            default_commit = args.range_.split("..")[-1] or "HEAD"
        else:
            base = args.base or ann.get("base") or "origin/develop"
            if subprocess.run(["git", "rev-parse", "--verify", "--quiet", base],
                              cwd=repo, capture_output=True).returncode != 0:
                sys.exit(f"error: base ref '{base}' not found. Pass --base <ref> or --range <a>..<b>.")
            diff_args = [base]
            default_commit = "HEAD"
        commit_ref = args.commit or ann.get("commit") or default_commit
        title = args.title or ann.get("title") or "Code review"
        strip_prefixes = (args.strip_prefixes.split(",") if args.strip_prefixes
                          else ann.get("strip_prefixes", DEFAULT_STRIP_PREFIXES))
        out = Path(args.out).resolve() if args.out else default_out_path(git, repo)
        page, index = build_page(git, diff_args, ann, commit_ref, strip_prefixes, title, out.stem, repo)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(page, encoding="utf-8")

    # Carry existing review comments across the regen: re-stamp each thread's
    # anchor against the new diff (ok/moved/lost). Never touches message bodies
    # or status — only anchors — so it can't clobber the in-flight review.
    comments_path = out.with_name(out.stem + "-comments.json")
    reanchor_comments(comments_path, index, _page_texts(page))

    distro = os.environ.get("WSL_DISTRO_NAME")
    url = f"file://wsl.localhost/{distro}{out}" if distro else out.as_uri()
    print(f"wrote {out}")
    print(f"open: {url}")

    # Directive errors (malformed, bad ranges, cut statements, empty embeds) never fail the render:
    # each renders an inline note, the page lists them in a banner, and the same
    # list lands beside the page as <stem>-errors.json — the file the
    # host's Notify prompt points the agent at (the agent never runs this tool).
    # Removed when the package is clean, so a stale list can't outlive its fix.
    errors_path = out.with_name(out.stem + "-errors.json")
    if errors:
        errors_path.write_text(json.dumps(errors, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print("note — directive errors:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
    elif errors_path.exists():
        errors_path.unlink()


if __name__ == "__main__":
    main()
