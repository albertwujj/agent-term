"""Pins the package directive grammar and the directive-errors surface.

Run from the repo root:  python3 -m unittest src.tools.review_test
(needs git and markdown-it-py, like review.py itself).
"""
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import review  # noqa: E402


def sh(cwd, *args):
    return subprocess.run(args, cwd=cwd, check=True, capture_output=True, text=True).stdout


class DirectiveGrammar(unittest.TestCase):
    def test_strict_forms_parse(self):
        ok = {
            ":::diff a.py": ("diff", "a.py", None, None),
            ":::diff a.py L4-9": ("diff", "a.py", "4", "9"),
            ":::code a.py L42-42": ("code", "a.py", "42", "42"),
            ":::code a.py": ("code", "a.py", None, None),
        }
        for line, want in ok.items():
            self.assertEqual(review.parse_directive(line), want, line)

    def test_loose_forms_are_malformed_directives(self):
        for line in (":::code a.py L42", ":::code a.py 42-42", ":::code a.py L42:42",
                     ":::diff a.py L7-", ":::diff a.py L7-9 extra"):
            self.assertIsNone(review.parse_directive(line), line)
            self.assertTrue(review._DIRECTIVE_HEAD.match(line), line)
        self.assertIsNone(review._DIRECTIVE_HEAD.match("::: code a.py L1-2"))


class SplitDiffLayout(unittest.TestCase):
    def test_hunk_header_spans_both_diff_sides(self):
        rendered = review.render_split(
            "@@ -1 +1 @@ example", [("ctx", 1, 1, "line")])

        self.assertIn(
            '<tr class="hh"><td class="code" colspan="4">@@ -1 +1 @@ example</td></tr>',
            rendered)
        self.assertNotIn('<tr class="hh"><td class="ln">', rendered)

    def test_rows_are_grouped_by_change_for_the_one_column_layout(self):
        # Side by side the groups show nothing. In one column a change's old
        # lines go over its new ones, each row saying where it is in its change.
        rendered = review.render_split(
            "@@ -1,4 +1,5 @@", [
                ("ctx", 1, 1, "same"),
                ("del", 2, None, "old a"),
                ("del", 3, None, "old b"),
                ("add", None, 2, "new a"),
                ("add", None, 3, "new b"),
                ("add", None, 4, "new c"),
                ("ctx", 4, 5, "same again"),
                ("add", None, 6, "one more"),
            ])
        groups = re.findall(r"<tbody( class=\"chg\")?>(.*?)</tbody>", rendered)
        self.assertEqual([bool(cls) for cls, _ in groups], [False, True, False, True],
                         "the header with the first unchanged line, a change, what is between, a change")
        first = groups[1][1]
        self.assertEqual(re.findall(r'<tr style="--o:(\d+)">', first), ["1", "2", "3"])
        self.assertEqual(first.count('class="code del"'), 2)
        self.assertEqual(first.count('class="code add"'), 3)
        self.assertEqual(first.count('class="code empty"'), 1, "the third row has no old line")
        self.assertNotIn("--o", groups[0][1] + groups[2][1], "an unchanged row has no place in a change")
        self.assertEqual(re.findall(r'<tr style="--o:(\d+)">', groups[3][1]), ["1"], "each change counts from one")

    def test_a_removal_after_an_addition_is_its_own_change(self):
        rendered = review.render_split(None, [
            ("add", None, 1, "added"),
            ("del", 1, None, "removed"),
        ])
        self.assertEqual(rendered.count('<tbody class="chg">'), 2)
        self.assertEqual(re.findall(r'<tr style="--o:(\d+)">', rendered), ["1", "1"])

    def test_the_page_has_a_one_column_layout_for_a_narrow_window(self):
        narrow = review.TEMPLATE[review.TEMPLATE.index("@media(max-width:900px){"):]
        narrow = narrow[:narrow.index("</style>")]
        for rule in (
            "#toc{display:none}",
            ".d-split tbody{display:grid;grid-template-columns:48px minmax(0,1fr)}",
            ".d-split tr{display:contents}",
            ".d-split td.empty,.d-split td.ctx[data-side=old]{display:none}",
            ".d-split tbody.chg td[data-side=old],.d-split tbody.chg tr[data-side=old]>td{order:var(--o,0)}",
            ".cv{grid-template-columns:minmax(0,1fr)}",
        ):
            self.assertIn(rule, narrow)

    def test_added_file_keeps_new_code_on_right(self):
        rendered = review.render_split(
            "@@ -0,0 +1,2 @@", [
                ("add", None, 1, "first"),
                ("add", None, 2, "second"),
            ])

        self.assertIn('<table class="d-split"><colgroup>', rendered)
        self.assertEqual(rendered.count('<col class="gutter">'), 2)
        self.assertIn('colspan="4">@@ -0,0 +1,2 @@', rendered)
        self.assertIn('data-side="new" data-line="1"', rendered)
        self.assertIn('class="ln empty"', rendered)
        self.assertNotIn('data-side="old"', rendered)

    def test_deleted_file_keeps_old_code_on_left(self):
        rendered = review.render_split(
            "@@ -1,2 +0,0 @@", [
                ("del", 1, None, "first"),
                ("del", 2, None, "second"),
            ])

        self.assertIn('<table class="d-split"><colgroup>', rendered)
        self.assertIn('data-side="old" data-line="1"', rendered)
        self.assertIn('class="ln empty"', rendered)
        self.assertNotIn('data-side="new"', rendered)

    def test_real_comparison_stays_split(self):
        rendered = review.render_split(
            "@@ -1 +1 @@", [
                ("del", 1, None, "before"),
                ("add", None, 1, "after"),
            ])

        self.assertIn('<table class="d-split">', rendered)
        self.assertEqual(rendered.count('<col class="gutter">'), 2)
        self.assertIn('data-side="old" data-line="1"', rendered)
        self.assertIn('data-side="new" data-line="1"', rendered)


class WrappedLineHang(unittest.TestCase):
    """Where the rows a long line wraps onto start (`wrap_hang`)."""

    def hang(self, line, lang=review.PY, state=None):
        return review.toks_to_html(review.highlight_line(line, state, lang)[0]).hang

    def test_code_hangs_under_its_first_character(self):
        self.assertEqual(self.hang("        call(a, b)"), 8)
        self.assertEqual(self.hang("    x = 1  # trailing"), 4)
        self.assertEqual(self.hang("top_level()"), 0)

    def test_comment_hangs_under_its_text(self):
        self.assertEqual(self.hang("    # text"), 6)
        self.assertEqual(self.hang("    // text", review.CLIKE), 7)
        self.assertEqual(self.hang("     * text", review.CLIKE, ("com", "*/")), 7)

    def test_comment_list_item_hangs_under_the_item_text(self):
        self.assertEqual(self.hang("    # 1. first"), 9)
        self.assertEqual(self.hang("    # - first"), 8)
        # The hand-wrapped rest of an item already sits there.
        self.assertEqual(self.hang("    #    rest"), 9)

    def test_tab_counts_to_its_stop(self):
        self.assertEqual(self.hang("\t\tcall()", review.CLIKE), 16)
        self.assertEqual(self.hang("\t\t// text", review.CLIKE), 19)

    def test_closing_a_block_comment_is_not_a_marker(self):
        self.assertEqual(self.hang("     */", review.CLIKE, ("com", "*/")), 5)

    def test_blank_line_has_no_hang(self):
        self.assertEqual(self.hang(""), 0)
        self.assertEqual(self.hang("        "), 0)

    def test_cell_carries_the_hang_and_keeps_the_line_text(self):
        line = "        # note"
        code = review.toks_to_html(review.highlight_line(line, None, review.PY)[0])
        rendered = review.render_split(None, [("add", None, 7, code)])

        self.assertIn(
            '<td class="code add" data-side="new" data-line="7" style="--hang:10">'
            '        <span class="c-com"># note</span></td>', rendered)
        self.assertIn("text-indent:min(calc(var(--hang,0)*1ch),50%) hanging", review.TEMPLATE)

    def test_unindented_cell_has_no_style(self):
        code = review.toks_to_html(review.highlight_line("x = 1", None, review.PY)[0])
        rendered = review.render_split(None, [("ctx", 3, 3, code)])

        self.assertNotIn("style=", rendered)


class DecisionHeadings(unittest.TestCase):
    def render(self, text):
        nav = []
        body = review._decorate_headings(review.md_render(text), nav, [0])
        return body, "\n".join(nav)

    def test_state_changes_keep_visible_text_ids_and_inline_formatting(self):
        results = []
        for state in ("unconfirmed", "confirmed"):
            body, nav = self.render(
                f'## [{state}] Decision: **link lifetime** & `<expiry>`\n\n'
                '### [unconfirmed] Decision: nested decision\n\n## Ordinary heading')
            self.assertIn(f'class="rv-decision rv-decision-{state}"', body)
            self.assertIn('Decision: <strong>link lifetime</strong>', body)
            self.assertIn('<code>&lt;expiry&gt;</code>', body)
            self.assertIn(f'aria-label="Decision: link lifetime &amp; &lt;expiry&gt; — {state}"', body)
            self.assertIn('class="toc-link toc-sub rv-decision rv-decision-unconfirmed"', nav)
            self.assertIn('href="#sec-3">Ordinary heading</a>', nav)
            self.assertIn('id="sec-1"', body)
            results.append((review._visible_text(body), review._visible_text(nav)))
        self.assertEqual(results[0], results[1])

    def test_only_literal_heading_markers_are_decisions(self):
        for text in ('## [confirmed] Decision:', '## [unknown] Decision: expiry',
                     '## `[unconfirmed] Decision:` example', '## Decision: ordinary',
                     '[unconfirmed] Decision: a paragraph',
                     '## Ordinary [confirmed] Decision: words'):
            body, nav = self.render(text)
            self.assertNotIn('rv-decision', body + nav, text)

    def test_heading_quote_survives_settlement_and_reopening(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp) / 'review-comments.json'
            store.write_text(json.dumps({'threads': [{
                'id': 'decision-comment',
                'anchor': {'path': '(note 1)', 'snippet': 'Decision: link lifetime'},
                'messages': [{'author': 'user', 'body': 'Use 90 days.'}],
            }]}))
            original = store.read_bytes()
            for state in ('confirmed', 'unconfirmed'):
                body, _ = self.render(f'## [{state}] Decision: link lifetime')
                review.reanchor_comments(store, {}, review._visible_text(body))
                verdict = json.loads((Path(tmp) / 'review-reanchor.json').read_text())
                self.assertEqual(verdict['threads'][0]['anchor_status'], 'ok')
                self.assertEqual(store.read_bytes(), original)


class CardEditAnchors(unittest.TestCase):
    """An edit on a markdown card quotes its block as the file now reads,
    without the words git removed; a quote of the block as shown still holds."""

    def test_quote_of_the_new_text_is_found(self):
        page = ('<section class="card file" data-path="plan.md"><div class="md-render">'
                '<p>The <del>quick</del><ins>slow</ins> fox <strong>jumps</strong>.</p></div></section>')
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp) / 'review-comments.json'
            store.write_text(json.dumps({'threads': [
                {'id': 'edit', 'anchor': {'path': 'plan.md', 'snippet': 'The slow fox jumps.', 'wholeBlock': True},
                 'messages': [{'author': 'user', 'body': '[Edit]\nThe slow <del>fox </del>jumps.\n[/Edit]'}]},
                {'id': 'shown', 'anchor': {'path': 'plan.md', 'snippet': 'quickslow fox'},
                 'messages': [{'author': 'user', 'body': 'why?'}]},
                {'id': 'gone', 'anchor': {'path': 'plan.md', 'snippet': 'The quick fox jumps.'},
                 'messages': [{'author': 'user', 'body': 'and this?'}]},
            ]}))
            review.reanchor_comments(store, {}, review._page_texts(page))
            verdicts = {t['id']: t['anchor_status'] for t in json.loads(
                (Path(tmp) / 'review-reanchor.json').read_text())['threads']}
        self.assertEqual(verdicts, {'edit': 'ok', 'shown': 'ok', 'gone': 'lost'})


class JournalRepoints(unittest.TestCase):
    """A thread the agent repointed in its journal is judged where it now points."""

    def verdicts(self, tmp, page_text):
        store = Path(tmp) / 'review-comments.json'
        review.reanchor_comments(store, {}, page_text)
        return {t['id']: t for t in json.loads(
            (Path(tmp) / 'review-reanchor.json').read_text())['threads']}

    def test_repointed_quote_is_found_and_its_anchor_emitted(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp) / 'review-comments.json'
            store.write_text(json.dumps({'threads': [
                {'id': 't1', 'anchor': {'path': '(note 2)', 'snippet': 'the old wording', 'context': 'the old wording'},
                 'anchor_status': 'lost', 'messages': [{'author': 'user', 'body': 'which?'}]},
                {'id': 't2', 'anchor': {'path': '(note 3)', 'snippet': 'gone for good'},
                 'messages': [{'author': 'user', 'body': 'and this?'}]},
            ]}))
            original = store.read_bytes()
            page = 'A note with the new wording in it.'
            self.assertEqual(self.verdicts(tmp, page)['t1']['anchor_status'], 'lost')
            (Path(tmp) / 'review-agent.jsonl').write_text('\n'.join([
                json.dumps({'thread': 't1', 'body': 'Reworded.', 'ts': 1}),
                json.dumps({'thread': 't1', 'anchor': {'snippet': 'an earlier try', 'context': 'an earlier try'}, 'ts': 2}),
                json.dumps({'thread': 't1', 'anchor': {'snippet': 'the new wording', 'context': 'the new wording'}, 'ts': 3}),
                json.dumps({'thread': 'no-such-thread', 'anchor': {'snippet': 'the new wording'}, 'ts': 4}),
                '{"thread": "t2", "anchor": {"snippet": "the new wor',  # a torn last line
            ]))
            verdicts = self.verdicts(tmp, page)
            self.assertEqual(verdicts['t1']['anchor_status'], 'ok')
            # The store takes the repointed anchor with the verdict, path kept.
            self.assertEqual(verdicts['t1']['anchor'],
                             {'path': '(note 2)', 'snippet': 'the new wording', 'context': 'the new wording'})
            self.assertEqual(verdicts['t2']['anchor_status'], 'lost')
            self.assertEqual(store.read_bytes(), original)

    def test_quote_beside_inline_markup_is_still_on_the_page(self):
        # The viewer reads a quote and its context from the DOM, where inline
        # markup leaves no space; the page's text here has one per tag.
        page = ('<div class="md-render"><ul><li><code>open</code> — you are <strong>blocked</strong>: '
                'you cannot finish. <del>Your reply</del><ins>Say</ins> <del>must say </del>exactly '
                'what you need.</li></ul></div>')
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp) / 'review-comments.json'
            store.write_text(json.dumps({'threads': [
                {'id': 'beside', 'anchor': {'path': 'contract.md', 'snippet': 'exactly what you need.',
                                            'context': 'open — you are blocked: you cannot finish. '
                                                       'Your replySay must say exactly what you need.'}},
                {'id': 'absent', 'anchor': {'path': 'contract.md', 'snippet': 'exactly what you need.',
                                            'context': 'open — you are stuck: exactly what you need.'}},
                {'id': 'empty', 'anchor': {'path': 'contract.md', 'snippet': '  '}},
            ]}))
            verdicts = self.verdicts(tmp, review._visible_text(page))
            self.assertEqual({k: v['anchor_status'] for k, v in verdicts.items()},
                             {'beside': 'ok', 'absent': 'lost', 'empty': 'lost'})

    def test_repointed_code_line_is_matched_on_its_side(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp) / 'review-comments.json'
            store.write_text(json.dumps({'threads': [{
                'id': 't1', 'anchor': {'path': 'a.py', 'side': 'new', 'line': '4', 'snippet': 'return old'},
                'messages': [{'author': 'user', 'body': 'rename it'}],
            }]}))
            (Path(tmp) / 'review-agent.jsonl').write_text(
                json.dumps({'thread': 't1', 'anchor': {'snippet': 'return renamed', 'line': '9'}}) + '\n')
            review.reanchor_comments(store, {'a.py': {'new': {'return renamed': ['9']}}}, '')
            [verdict] = json.loads((Path(tmp) / 'review-reanchor.json').read_text())['threads']
            self.assertEqual((verdict['anchor_status'], verdict['anchor']['line'], verdict['anchor']['snippet']),
                             ('ok', '9', 'return renamed'))


class DirectiveErrors(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name).resolve()
        sh(self.repo, "git", "init", "-q", "-b", "main")
        sh(self.repo, "git", "config", "user.email", "t@example.com")
        sh(self.repo, "git", "config", "user.name", "t")
        (self.repo / "a.py").write_text("".join(f"line {i}\n" for i in range(1, 11)))
        sh(self.repo, "git", "add", ".")
        sh(self.repo, "git", "commit", "-qm", "base")
        self.base = sh(self.repo, "git", "rev-parse", "HEAD").strip()
        (self.repo / "a.py").write_text(
            "".join(f"line {i}\n" for i in range(1, 8)) + "new 8\nline 9\nline 10\n")
        sh(self.repo, "git", "commit", "-qam", "change")
        self.tip = sh(self.repo, "git", "rev-parse", "HEAD").strip()
        self.pkg = self.repo / "rv" / "rv.md"
        self.pkg.parent.mkdir()
        self.errors_file = self.pkg.with_name("rv-errors.json")

    def tearDown(self):
        self.tmp.cleanup()

    def render(self, body):
        self.pkg.write_text(f"---\nrange: {self.base}..{self.tip}\n---\n\n{body}")
        r = subprocess.run([sys.executable, str(HERE / "review.py"), str(self.pkg)],
                           cwd=self.repo, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return self.pkg.with_suffix(".html").read_text(), r.stderr

    def test_malformed_and_bad_ranges_surface(self):
        page, err = self.render("## S\nwhy\n\n:::code a.py L2\n:::code a.py\n:::diff a.py L8-8\n")
        self.assertIn('class="rv-banner rv-errors"', page)
        self.assertIn("2 directive errors", page)
        self.assertIn('data-rv-regen="errors"', page)
        self.assertIn("malformed directive", page)
        self.assertNotIn("<p>:::code a.py L2", page)  # a bad directive is never prose
        errors = json.loads(self.errors_file.read_text())
        self.assertEqual(len(errors), 2, errors)
        self.assertTrue(errors[0].startswith(":::code a.py L2: malformed directive"), errors)
        self.assertIn("needs a line range", errors[1])
        self.assertIn("directive errors", err)

    def test_clean_package_has_no_banner_and_removes_sidecar(self):
        self.render(":::code a.py L2\n")
        self.assertTrue(self.errors_file.exists())
        page, err = self.render("## S\nwhy\n\n:::code a.py L2-3\n:::diff a.py L8-8\n")
        self.assertNotIn('class="rv-banner rv-errors"', page)
        self.assertNotIn('data-rv-regen="errors"', page)
        self.assertFalse(self.errors_file.exists())
        self.assertEqual(err.strip(), "")

    def test_ranged_diff_does_not_repeat_path_and_range_inside_table(self):
        page, err = self.render(":::diff a.py L8-8\n")

        self.assertIn('<span class="stat">L8-8</span>', page)
        self.assertNotIn("a.py @ L8-8", page)
        self.assertNotIn('<tr class="hh">', page)
        self.assertEqual(err.strip(), "")

    def test_missing_diff_range_is_a_directive_error(self):
        page, err = self.render(":::diff a.py\n")

        self.assertIn(":::diff needs a line range", page)
        self.assertIn('class="rv-banner rv-errors"', page)
        self.assertNotIn('<table class="d-split">', page)
        self.assertIn("directive errors", err)

    def test_range_starting_on_an_edited_line_keeps_its_old_side(self):
        page, _ = self.render(":::diff a.py L8-8\n")

        self.assertIn('data-side="old" data-line="8"', page)
        self.assertIn('data-side="new" data-line="8"', page)


HELPER = ("def helper(items, limit):\n"
          "    total = 0\n"
          "    for item in items:\n"
          "        if item.enabled:\n"
          "            total += item.weight\n"
          "    return min(total, limit) if limit else total\n")
KEEP = "def keep():\n    return 0\n"


def indent(text):
    return "".join("    " + line for line in text.splitlines(True))


class PackageRepoCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name).resolve()
        sh(self.repo, "git", "init", "-q", "-b", "main")
        sh(self.repo, "git", "config", "user.email", "t@example.com")
        sh(self.repo, "git", "config", "user.name", "t")
        self.pkg = self.repo / "rv" / "rv.md"

    def tearDown(self):
        self.tmp.cleanup()

    def commit(self, files):
        for name, text in files.items():
            (self.repo / name).write_text(text)
        sh(self.repo, "git", "add", "-A")
        sh(self.repo, "git", "commit", "-qm", "c")
        return sh(self.repo, "git", "rev-parse", "HEAD").strip()

    def render(self, base, tip, body):
        self.pkg.parent.mkdir(exist_ok=True)
        self.pkg.write_text(f"---\nrange: {base}..{tip}\n---\n\n{body}")
        r = subprocess.run([sys.executable, str(HERE / "review.py"), str(self.pkg)],
                           cwd=self.repo, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        errors = self.pkg.with_name("rv-errors.json")
        return (self.pkg.with_suffix(".html").read_text(),
                json.loads(errors.read_text()) if errors.exists() else [])


class RequiredRanges(PackageRepoCase):
    def test_diff_range_is_required_for_every_file_type(self):
        paths = [f"file.{ext}" for ext in ("py", "js", "ts", "go", "rs", "sh", "txt", "md", "markdown", "cfg")]
        base = self.commit({p: "original value\n" for p in paths})
        tip = self.commit({p: "updated value\n" for p in paths})
        page, errors = self.render(base, tip, "\n".join(f":::diff {p}" for p in paths))

        self.assertEqual(errors, [f"{p}: :::diff needs a line range: L<start>-<end>" for p in paths])
        page = main_html(page)
        self.assertNotIn('class="md-render"', page)
        self.assertNotIn('<table class="d-split">', page)
        self.assertNotIn("updated value", page)

    def test_deleted_source_file_can_be_reviewed_at_line_one(self):
        base = self.commit({"a.py": "first = 1\nlast = 2\n"})
        (self.repo / "a.py").unlink()
        sh(self.repo, "git", "commit", "-qam", "delete")
        tip = sh(self.repo, "git", "rev-parse", "HEAD").strip()
        page, errors = self.render(base, tip, ":::diff a.py L1-1")

        self.assertEqual(errors, [])
        self.assertIn('data-side="old" data-line="1"', page)
        self.assertIn('data-side="old" data-line="2"', page)
        self.assertNotIn('data-side="new"', page)

    def test_deletion_at_end_is_shown_at_the_gap_after_the_last_line(self):
        base = self.commit({"a.py": "keep = 1\nremove = 2\n"})
        tip = self.commit({"a.py": "keep = 1\n"})
        page, errors = self.render(base, tip, ":::diff a.py L2-2")

        self.assertEqual(errors, [])
        self.assertIn('data-side="old" data-line="2"', page)
        self.assertNotIn('data-side="new"', page)

    def test_deletion_before_a_surviving_line_is_in_its_range(self):
        base = self.commit({"a.py": "keep = 1\nremove = 2\nlast = 3\n"})
        tip = self.commit({"a.py": "keep = 1\nlast = 3\n"})
        page, errors = self.render(base, tip, ":::diff a.py L2-2")

        self.assertEqual(errors, [])
        self.assertIn('data-side="old" data-line="2"', page)
        self.assertIn('data-side="new" data-line="2"', page)
        self.assertNotIn('data-side="new" data-line="1"', page)


class MovesAndRanges(PackageRepoCase):
    def tints(self, page):
        return dict((int(ln), cls.strip() or "ctx") for cls, ln in re.findall(
            r'<td class="code([^"]*)" data-side="new" data-line="(\d+)"', page))

    def move_helper_into_class(self, helper):
        base = self.commit({"a.py": KEEP + "\n\n" + HELPER, "b.py": "class B:\n    pass\n"})
        tip = self.commit({"a.py": KEEP, "b.py": "class B:\n    pass\n\n" + indent(helper)})
        return base, tip

    def test_reindented_move_is_marked_moved_not_changed(self):
        base, tip = self.move_helper_into_class(HELPER)
        page, errors = self.render(base, tip, "## Move\nwhy\n\n:::code b.py L4-9\n")

        self.assertEqual(errors, [])
        self.assertEqual(set(self.tints(page).values()), {"mv"})
        self.assertIn('<span class="cv-tag mv">moved from a.py L5-10</span>', page)
        self.assertNotIn("cv-tag warn", page)

    def test_line_edited_in_a_move_stays_changed(self):
        base, tip = self.move_helper_into_class(
            HELPER.replace("item.weight", "item.weight * 2"))
        page, errors = self.render(base, tip, "## Move\nwhy\n\n:::code b.py L4-9\n")

        tints = self.tints(page)
        self.assertEqual(tints[8], "add")
        self.assertEqual({tints[ln] for ln in (4, 5, 6, 7, 9)}, {"mv"})
        self.assertIn("moved from a.py L5-10", page)
        self.assertIn("1 line changed", page)
        self.assertEqual(len(errors), 1, errors)

    def test_copy_whose_original_stays_is_changed(self):
        base = self.commit({"a.py": HELPER})
        tip = self.commit({"b.py": HELPER})
        page, errors = self.render(base, tip, ":::code b.py L1-6\n")

        self.assertEqual(set(self.tints(page).values()), {"add"})
        self.assertNotIn("moved from", page)
        self.assertEqual(len(errors), 1, errors)

    def test_range_across_hunks_shows_the_gap(self):
        base = self.commit({"f.py": "".join(f"x = {i}\n" for i in range(1, 41))})
        tip = self.commit({"f.py": "".join(
            f"x = {i}{'  # edited' if i in (5, 30) else ''}\n" for i in range(1, 41))})
        page, errors = self.render(base, tip, ":::diff f.py L5-30\n")

        self.assertEqual(errors, [])
        self.assertEqual(page.count('<tr class="hh">'), 1)
        self.assertRegex(page, r'<tr class="hh"><td class="code" colspan="4">@@ -27,7 \+27,7 @@')
        for side in ("old", "new"):
            for ln in (5, 30):
                self.assertIn(f'data-side="{side}" data-line="{ln}"', page)


def main_html(page):
    """The page's generated content, without the template's CSS and script."""
    return page[page.index("<main>"):page.index("</main>")]


FINDER = ("class Finder:\n"                                                   # 1
          "    def neighbor_uids(self, cell):\n"                              # 2
          '        """uids of the coverage and relational neighbors."""\n'    # 3
          "        uid = cell.uid\n"                                          # 4
          "        return ({n.uid for n in self.hetnet.get(uid, [])},\n"      # 5
          "                {n.uid for n in self.relational.get(uid, [])})\n"  # 6
          "\n"                                                                # 7
          "    def count(self, cell):\n"                                      # 8
          "        if cell.enabled:\n"                                        # 9
          "            return len(self.hetnet)\n"                             # 10
          "        return 0\n")                                               # 11


def cut_error(rng, edge, line):
    return (f"a.py: {rng} {edge} partway through a statement: L{line} is part of it, is changed too, "
            f"and no :::diff shows it; {edge[:-1]} the range where a statement {edge}.")


class StatementCuts(PackageRepoCase):
    """A :::diff range that stops inside a statement is an error; one that
    leaves changed code out at a statement's edge is the agent's choice."""

    def finder(self, body):
        base = self.commit({"a.py": "class Finder:\n    pass\n"})
        tip = self.commit({"a.py": FINDER})
        page, errors = self.render(base, tip, body)
        return main_html(page), errors

    def test_range_ending_inside_a_parenthesis_is_an_error(self):
        page, errors = self.finder(":::diff a.py L2-5\n")

        self.assertEqual(errors, [cut_error("L2-5", "ends", 6)])
        self.assertIn('<span class="cv-tag warn">ends mid-statement</span>', page)
        self.assertIn('data-side="new" data-line="5"', page)

    def test_range_through_the_end_of_the_statement_is_clean(self):
        page, errors = self.finder(":::diff a.py L2-6\n")

        self.assertEqual(errors, [])
        self.assertNotIn("mid-statement", page)

    def test_range_starting_inside_a_parenthesis_is_an_error(self):
        page, errors = self.finder(":::diff a.py L6-6\n")

        self.assertEqual(errors, [cut_error("L6-6", "starts", 5)])
        self.assertIn('<span class="cv-tag warn">starts mid-statement</span>', page)

    def test_header_without_its_body_is_an_error(self):
        _, errors = self.finder(":::diff a.py L8-9\n")

        self.assertEqual(errors, [cut_error("L8-9", "ends", 10)])

    def test_whole_statements_of_a_longer_change_are_a_choice(self):
        # After a statement with more of the body below, under a header left
        # out, and before a dedent: changed lines lie past every edge.
        for rng in ("L2-4", "L4-6", "L9-10"):
            _, errors = self.finder(f":::diff a.py {rng}\n")
            self.assertEqual(errors, [], rng)

    def test_rest_shown_by_another_block_is_clean(self):
        page, errors = self.finder(":::diff a.py L2-5\n\nthe second set\n\n:::diff a.py L6-6\n")

        self.assertEqual(errors, [])
        self.assertNotIn("mid-statement", page)

    def test_unchanged_rest_of_a_statement_is_not_a_cut(self):
        base = self.commit({"a.py": FINDER.replace("self.hetnet.get", "self.old.get")})
        tip = self.commit({"a.py": FINDER})
        _, errors = self.render(base, tip, ":::diff a.py L5-5\n")

        self.assertEqual(errors, [])

    def test_docstring_cut_before_its_end_is_an_error(self):
        base = self.commit({"a.py": "x = 1\n"})
        tip = self.commit({"a.py": ("def f():\n"
                                    '    """Summary.\n'
                                    "\n"
                                    "    Detail.\n"
                                    '    """\n'
                                    "    return 1\n")})
        _, errors = self.render(base, tip, ":::diff a.py L1-4\n")
        self.assertEqual(errors, [cut_error("L1-4", "ends", 5)])

        _, errors = self.render(base, tip, ":::diff a.py L1-5\n")
        self.assertEqual(errors, [])

    def test_brace_block_cut_between_statements_is_a_choice(self):
        base = self.commit({"a.js": "const a = 1;\n"})
        tip = self.commit({"a.js": ("function total(items) {\n"
                                    "  const sum = items.reduce(add, 0);\n"
                                    "  return sum;\n"
                                    "}\n")})
        for rng in ("L1-2", "L2-3"):
            _, errors = self.render(base, tip, f":::diff a.js {rng}\n")
            self.assertEqual(errors, [], rng)


# Lines:     1            3                 5                 7
DOC = ("# Title\n\nAlpha paragraph.\n\nBravo paragraph.\n\nCharlie paragraph.\n\n"
       # 9          11               13                 15
       "## Second\n\nDelta paragraph.\n\nEcho paragraph.\n\nFoxtrot paragraph.\n")


class MarkdownRanges(PackageRepoCase):
    def render_md(self, old, new, directive):
        base = self.commit({"d.md": old})
        tip = self.commit({"d.md": new})
        page, errors = self.render(base, tip, directive + "\n")
        return main_html(page), errors

    def test_range_shows_only_the_changed_block(self):
        page, errors = self.render_md(
            DOC, DOC.replace("Bravo paragraph", "Bravo edited paragraph"), ":::diff d.md L1-16")

        self.assertEqual(errors, [])
        self.assertIn("<ins> edited</ins>", page)
        for unchanged in ("Alpha", "Charlie", "Delta", "Foxtrot"):
            self.assertNotIn(unchanged, page)
        self.assertIn('<div class="md-hh">Title</div>', page)

    def test_range_touching_part_of_a_block_shows_all_of_it(self):
        old = "Intro.\n\nFirst wrapped line\nsecond wrapped line\nthird wrapped line\n\nOutro.\n"
        page, errors = self.render_md(
            old, old.replace("third wrapped", "third rewrapped"), ":::diff d.md L5-5")

        self.assertEqual(errors, [])
        self.assertIn("First wrapped line", page)
        self.assertNotIn("Intro", page)

    def test_change_outside_the_range_stays_out(self):
        new = DOC.replace("Bravo paragraph", "Bravo edited paragraph") \
                 .replace("Echo paragraph", "Echo edited paragraph")
        page, errors = self.render_md(DOC, new, ":::diff d.md L1-9")

        self.assertEqual(errors, [])
        self.assertIn("Bravo", page)
        self.assertNotIn("Echo", page)

    def test_blocks_apart_are_separate_runs_under_their_headings(self):
        new = DOC.replace("Bravo paragraph", "Bravo edited paragraph") \
                 .replace("Echo paragraph", "Echo edited paragraph")
        page, errors = self.render_md(DOC, new, ":::diff d.md L1-16")

        self.assertEqual(errors, [])
        self.assertEqual(page.count('class="md-render"'), 2)
        self.assertIn('<div class="md-hh">⋯ Second</div>', page)
        self.assertNotIn("Delta", page)

    def test_adjacent_blocks_share_a_run(self):
        new = DOC.replace("Bravo paragraph", "Bravo edited paragraph") \
                 .replace("Charlie paragraph", "Charlie edited paragraph")
        page, _ = self.render_md(DOC, new, ":::diff d.md L1-16")

        self.assertEqual(page.count('class="md-render"'), 1)

    def test_run_opening_on_a_heading_has_no_section_band(self):
        page, errors = self.render_md(DOC, DOC.replace("## Second", "## Second part"), ":::diff d.md L9-9")

        self.assertEqual(errors, [])
        self.assertNotIn("md-hh", page)
        self.assertIn("<ins> part</ins>", page)

    def test_range_with_no_change_is_an_error(self):
        new = DOC.replace("Echo paragraph", "Echo edited paragraph")
        page, errors = self.render_md(DOC, new, ":::diff d.md L1-5")

        self.assertEqual(errors, ["d.md: no rendered change in range L1-5."])
        self.assertIn("(no rendered change in L1-5)", page)
        self.assertNotIn('class="md-render"', page)

    def test_reflow_that_renders_the_same_is_not_a_change(self):
        old = "One two three four.\n\nOutro.\n"
        _, errors = self.render_md(old, "One two\nthree four.\n\nOutro.\n", ":::diff d.md L1-2")

        self.assertEqual(errors, ["d.md: no rendered change in range L1-2."])

    def test_reindenting_code_is_a_change(self):
        old = "Intro.\n\n```py\nif x:\n  y()\n```\n"
        _, errors = self.render_md(old, old.replace("  y()", "    y()"), ":::diff d.md L3-6")

        self.assertEqual(errors, [])

    def test_broad_range_shows_only_changed_blocks(self):
        page, errors = self.render_md(
            DOC, DOC.replace("Bravo paragraph", "Bravo edited paragraph"), ":::diff d.md L1-16")

        self.assertEqual(errors, [])
        self.assertIn("<ins> edited</ins>", page)
        self.assertIn('<div class="md-hh">Title</div>', page)
        for unchanged in ("Alpha", "Charlie", "Delta", "Echo", "Foxtrot"):
            self.assertNotIn(unchanged, page)

    def test_broad_range_shows_distant_changes_under_their_headings(self):
        new = DOC.replace("Bravo paragraph", "Bravo edited paragraph") \
                 .replace("Echo paragraph", "Echo revised paragraph")
        page, errors = self.render_md(DOC, new, ":::diff d.md L1-16")

        self.assertEqual(errors, [])
        self.assertEqual(page.count('class="md-render"'), 2)
        self.assertIn("<ins> edited</ins>", page)
        self.assertIn("<ins> revised</ins>", page)
        self.assertIn('<div class="md-hh">⋯ Second</div>', page)
        for unchanged in ("Alpha", "Charlie", "Delta", "Foxtrot"):
            self.assertNotIn(unchanged, page)

    def test_range_keeps_deletions_at_both_ends(self):
        old = "First paragraph.\n\nMiddle paragraph.\n\nLast paragraph.\n"
        page, errors = self.render_md(old, "Middle paragraph.\n", ":::diff d.md L1-1")

        self.assertEqual(errors, [])
        self.assertIn("<del>First paragraph.</del>", page)
        self.assertIn("<del>Last paragraph.</del>", page)
        self.assertNotIn("Middle", page)

    def test_range_shows_a_deleted_file(self):
        base = self.commit({"d.md": DOC})
        (self.repo / "d.md").unlink()
        sh(self.repo, "git", "commit", "-qam", "delete")
        tip = sh(self.repo, "git", "rev-parse", "HEAD").strip()
        page, errors = self.render(base, tip, ":::diff d.md L1-1\n")

        self.assertEqual(errors, [])
        page = main_html(page)
        for removed in ("Title", "Alpha", "Bravo", "Charlie", "Second", "Delta", "Echo", "Foxtrot"):
            self.assertIn(f"<del>{removed}", page)
        self.assertNotIn("<ins>", page)

    def test_range_shows_an_added_file(self):
        base = self.commit({"other.py": "x = 1\n"})
        tip = self.commit({"d.md": DOC})
        page, errors = self.render(base, tip, ":::diff d.md L1-16\n")

        self.assertEqual(errors, [])
        page = main_html(page)
        for added in ("Title", "Alpha", "Bravo", "Charlie", "Second", "Delta", "Echo", "Foxtrot"):
            self.assertIn(f"<ins>{added}", page)
        self.assertNotIn("<del>", page)

    def test_reflow_in_a_broad_range_has_no_rendered_change(self):
        page, errors = self.render_md(
            "One two three four.\n\nOutro.\n", "One two\nthree four.\n\nOutro.\n", ":::diff d.md L1-2")

        self.assertEqual(errors, ["d.md: no rendered change in range L1-2."])
        self.assertIn("(no rendered change in L1-2)", page)
        self.assertNotIn('class="md-render"', page)
        self.assertNotIn("Outro", page)

    def test_legacy_page_also_shows_only_changed_blocks(self):
        base = self.commit({"d.md": DOC})
        tip = self.commit({"d.md": DOC.replace("Bravo paragraph", "Bravo edited paragraph")})
        page, _ = review.build_page(review.make_git(self.repo), [f"{base}..{tip}"], {},
                                    tip, [], "Review", "rv", self.repo)

        page = main_html(page)
        self.assertIn("<ins> edited</ins>", page)
        self.assertIn('<div class="md-hh">Title</div>', page)
        self.assertNotIn("Alpha", page)
        self.assertNotIn("Foxtrot", page)

    def test_removed_block_inside_the_range_shows_as_deleted(self):
        page, errors = self.render_md(DOC, DOC.replace("Echo paragraph.\n\n", ""), ":::diff d.md L9-14")

        self.assertEqual(errors, [])
        self.assertIn("<del>Echo", page)
        self.assertNotIn("Delta", page)

    def test_removed_block_at_the_range_edge_shows_and_away_from_it_does_not(self):
        new = DOC.replace("Echo paragraph.\n\n", "")
        at_edge, _ = self.render_md(DOC, new, ":::diff d.md L11-11")
        away, errors = self.render_md(DOC, new, ":::diff d.md L1-5")

        self.assertIn("<del>Echo", at_edge)
        self.assertNotIn("Echo", away)
        self.assertEqual(errors, ["d.md: no rendered change in range L1-5."])

    def test_edit_stays_with_its_own_block_among_adjacent_edits(self):
        old = ("The quick brown fox jumps over the lazy dog today.\n\n"
               "Pack my box with five dozen liquor jugs right now.\n\n"
               "How vexingly quick daft zebras jump over fences here.\n")
        new = (old.replace("today", "tonight").replace("right now", "right away")
               .replace("fences here", "fences there"))
        page, errors = self.render_md(old, new, ":::diff d.md L3-3")

        self.assertEqual(errors, [])
        self.assertIn("Pack my box", page)
        self.assertIn("<del>now.</del>", page)
        self.assertNotIn("quick", page)

    def test_rewritten_block_reads_as_removed_and_added(self):
        page, errors = self.render_md(
            "Intro.\n\nCompletely different words appear here now.\n",
            "Intro.\n\nNothing about this sentence survives from before.\n", ":::diff d.md L3-3")

        self.assertEqual(errors, [])
        self.assertIn("<p><del>Completely different words appear here now.</del></p>", page)
        self.assertIn("<p><ins>Nothing about this sentence survives from before.</ins></p>", page)

    def test_block_changing_element_does_not_interleave_tags(self):
        page, errors = self.render_md("Intro.\n\nSame words here.\n", "Intro.\n\n## Same words here.\n", ":::diff d.md L3-3")

        self.assertEqual(errors, [])
        self.assertIn("<p><del>Same words here.</del></p>", page)
        self.assertIn("<h2><ins>Same words here.</ins></h2>", page)

    def test_range_in_an_added_file_shows_blocks_in_the_range(self):
        base = self.commit({"other.md": "x\n"})
        tip = self.commit({"d.md": DOC})
        page, errors = self.render(base, tip, ":::diff d.md L5-7\n")

        self.assertEqual(errors, [])
        page = main_html(page)
        self.assertIn("<ins>Bravo", page)
        self.assertIn("<ins>Charlie", page)
        self.assertNotIn("Alpha", page)
        self.assertNotIn("Delta", page)

    def test_only_the_changed_list_item_shows(self):
        old = "".join(f"- item {i}\n" for i in range(1, 11))
        page, errors = self.render_md(old, old.replace("item 5", "item five"), ":::diff d.md L1-10")

        self.assertEqual(errors, [])
        self.assertRegex(page, r"<ul>\s*<li>item <del>5</del><ins>five</ins></li>\s*</ul>")
        self.assertNotIn("item 4", page)
        self.assertNotIn("item 6", page)

    def test_ordered_item_keeps_its_number(self):
        old = "".join(f"{i}. item {i}\n" for i in range(1, 11))
        page, errors = self.render_md(old, old.replace("item 5", "item five"), ":::diff d.md L1-10")

        self.assertEqual(errors, [])
        self.assertIn('<ol start="5">', page)

    def test_inserting_a_list_item_changes_only_that_item(self):
        old = "".join(f"{i}. item {i}\n" for i in range(1, 6))
        new = "1. item 1\n2. inserted\n" + "".join(f"{i + 1}. item {i}\n" for i in range(2, 6))
        page, errors = self.render_md(old, new, ":::diff d.md L1-6")

        self.assertEqual(errors, [])
        self.assertIn("<ins>inserted</ins>", page)
        self.assertNotIn("item 3", page)

    def test_adjacent_items_share_one_list(self):
        old = "- item 1\n- item 2\n- item 3\n- item 4\n"
        new = old.replace("item 2", "item two").replace("item 3", "item three")
        page, _ = self.render_md(old, new, ":::diff d.md L1-4")

        self.assertEqual(page.count("<ul>"), 1)
        self.assertEqual(page.count("<li>"), 2)

    def test_list_kind_change_is_a_change(self):
        page, errors = self.render_md("- item 1\n- item 2\n", "1. item 1\n2. item 2\n", ":::diff d.md L1-2")

        self.assertEqual(errors, [])
        self.assertIn("<ol>", page)

    def test_link_definition_outside_the_range_still_resolves(self):
        old = "See [the guide][g] first.\n\nOutro.\n\n[g]: https://example.com/guide\n"
        page, errors = self.render_md(old, old.replace("first", "before anything"), ":::diff d.md L1-1")

        self.assertEqual(errors, [])
        self.assertIn('href="https://example.com/guide"', page)

    def test_blocks_reassemble_into_the_whole_render(self):
        text = ("# T\n\nPara [a][r].\n\n- one\n- two\n\n  nested para\n\n3. three\n4. four\n\n"
                "> quote\n\n```py\nx = 1\n```\n\n| a |\n|---|\n| 1 |\n\n---\n\n[r]: https://e.x\n")

        blocks = review._md_blocks(text)
        tags = [b.tag for b in blocks]
        self.assertEqual(tags, ["h1", "p", "li", "li", "li", "li", "blockquote", "code", "table", "hr"])
        for b in blocks:
            self.assertLess(b.start, b.end)
        self.assertEqual(blocks[4].number, 3)

        self.assertEqual(review._render_md_run([(b, b) for b in blocks]), review.md_render(text))


if __name__ == "__main__":
    unittest.main()
