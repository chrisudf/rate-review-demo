import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from rates.notify import main, message, new_moves, shared_lines, title

MOVE = {"on": "2026-12-22", "since": "2026-12-15", "OO_PI": -0.25, "OO_IO": -0.25, "INV_PI": -0.25, "INV_IO": -0.25}
OLDER = {"on": "2026-11-10", "since": "2026-11-03", "OO_PI": 0.25}


def run(*args):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = main([str(a) for a in args])
    return code, out.getvalue()


class NewMovesTest(unittest.TestCase):
    def test_only_moves_the_build_before_did_not_have_are_new(self):
        previous = {"moves": {"Westpac": [OLDER]}}
        new = {"moves": {"Westpac": [OLDER, MOVE], "ANZ": [{"on": "2026-12-22", "since": "2026-12-15", "INV_IO": 0.1}]}}
        found = new_moves(new, previous)
        self.assertEqual([brand for brand, _ in found], ["ANZ", "Westpac"])
        self.assertEqual(found[1][1], MOVE)
        # The same file again, a build with nothing recorded, and files that cannot be read.
        self.assertEqual(new_moves(new, new), [])
        self.assertEqual(new_moves({"moves": {}}, previous), [])
        self.assertEqual(new_moves({}, None), [])
        self.assertEqual(new_moves({"moves": {"Westpac": "x", "ANZ": [{"OO_PI": 1}, "x"]}}, None), [])
        # With no build before, everything recorded is new.
        self.assertEqual(len(new_moves(new, None)), 3)


class MessageTest(unittest.TestCase):
    def test_title_names_up_to_three_lenders(self):
        self.assertEqual(title([("Westpac", MOVE)]), "Variable rates moved: Westpac (refresh of 2026-12-22)")
        three = [("Westpac", MOVE), ("ANZ", MOVE), ("ing", MOVE)]
        self.assertEqual(title(three), "Variable rates moved: ANZ, ing, Westpac (refresh of 2026-12-22)")
        self.assertEqual(title(three + [("NAB", MOVE)]), "Variable rates moved: 4 lenders (refresh of 2026-12-22)")

    def test_message_is_a_table_of_the_changes(self):
        found = [("ANZ", {"on": "2026-12-22", "since": "2026-12-15", "INV_IO": 0.1}), ("Westpac", MOVE), ("Zed", {"on": "2026-12-22", "OO_PI": -0.1})]
        text = message(found, site="https://example.com/rate-review/")
        self.assertIn("| Lender | Owner occ. P&I | Owner occ. IO | Investment P&I | Investment IO | Between refreshes |", text)
        self.assertIn("| ANZ | — | — | — | +0.10 | 2026-12-15 to 2026-12-22 |", text)
        self.assertIn("| Westpac | −0.25 | −0.25 | −0.25 | −0.25 | 2026-12-15 to 2026-12-22 |", text)
        self.assertIn("| Zed | −0.10 | — | — | — | by 2026-12-22 |", text)
        self.assertIn('marked "check" on the page: https://example.com/rate-review/', text)
        self.assertNotIn("Not fetched in full", text)
        self.assertIn('on the page.', message(found))

    def test_lenders_not_fetched_in_full_are_named(self):
        text = message([("Westpac", MOVE)], held={"QBANK": {"on": "2026-12-15", "rows": []}, "Aaa": {}})
        self.assertIn("Not fetched in full this week, so not fully compared: Aaa, QBANK.", text)

    def test_a_lender_name_cannot_mention_anyone_or_break_the_table(self):
        found = [("Bank @someone | <b>x</b>\n[link]", MOVE)]
        self.assertIn("| Bank (at)someone / (b)x(/b) (link) | −0.25 |", message(found))
        self.assertNotIn("@", title(found))


SHARED = [
    {
        "brand": "Westpac",
        "updated": "2026-12-01",
        "source": "https://example.com/w",
        "kinds": [
            {"kind": "OO_PI", "change": -0.25, "on": "2026-12-22", "count": 1, "rate": 8.77},
            {"kind": "INV_IO", "change": 0, "on": "2026-12-22", "count": 2, "rate": 9.6},
        ],
    },
    {"brand": "ANZ", "updated": "2026-09-01", "kinds": [{"kind": "OO_PI", "change": 0.1, "on": "2026-11-10", "count": 1, "rate": 8.6}]},
]


class SharedTest(unittest.TestCase):
    def test_entries_of_the_lenders_that_moved_are_set_out(self):
        text = message([("Westpac", MOVE)], shared=SHARED)
        self.assertIn("### Shared reference rates to check", text)
        self.assertIn("| Westpac | Owner occ. P&I | 8.77% | 2026-12-01 | −0.25 by 2026-12-22 | 8.52% |", text)
        self.assertIn("| Westpac | Investment IO | 9.60% | 2026-12-01 | moved, last by 2026-12-22 | 9.60% |", text)
        # A lender marked for an earlier move is named, not set out.
        self.assertIn("Still marked from earlier moves: ANZ.", text)
        self.assertNotIn("| ANZ |", text)

    def test_a_products_entry_is_named_with_its_product(self):
        shared = [{"brand": "Westpac", "product": "Flexi First", "updated": "2026-12-10", "kinds": [{"kind": "OO_PI", "rate": 8.68, "change": -0.25, "on": "2026-12-22"}]}]
        text = "\n".join(shared_lines([("Westpac", MOVE)], shared))
        self.assertIn("| Westpac (Flexi First) | Owner occ. P&I | 8.68% | 2026-12-10 | −0.25 by 2026-12-22 | 8.43% |", text)
        odd = [{"brand": "Westpac", "product": 3, "updated": None, "kinds": [{"kind": "OO_PI", "rate": 8.68, "change": -0.25, "on": "2026-12-22"}]}]
        self.assertIn("| Westpac | Owner occ. P&I |", "\n".join(shared_lines([("Westpac", MOVE)], odd)))

    def test_no_entry_for_these_lenders_is_said_so(self):
        text = message([("ING", MOVE)], shared=[])
        self.assertIn("None of these lenders has an entry in the shared reference rate tables", text)
        self.assertNotIn("Still marked", text)
        self.assertIn("Still marked from earlier moves: ANZ, Westpac.", message([("ING", MOVE)], shared=SHARED))

    def test_without_the_list_the_section_is_left_out(self):
        self.assertEqual(shared_lines([("Westpac", MOVE)], None), [])
        self.assertNotIn("Shared reference rates", message([("Westpac", MOVE)]))

    def test_a_list_that_is_not_what_it_should_be_is_read_as_far_as_it_goes(self):
        odd = ["x", {"brand": "Westpac"}, {"brand": "Westpac", "updated": None, "kinds": ["x", {"kind": "??"}, {"kind": "OO_IO", "rate": "8", "change": 0.1, "on": "2026-12-22"}]}]
        text = "\n".join(shared_lines([("Westpac", MOVE)], odd))
        self.assertIn("| Westpac | Owner occ. IO | — | — | +0.10 by 2026-12-22 | — |", text)


class MainTest(unittest.TestCase):
    def test_prints_the_message_or_the_title_and_nothing_when_there_is_no_news(self):
        with tempfile.TemporaryDirectory() as folder:
            old, new = Path(folder) / "old.json", Path(folder) / "new.json"
            old.write_text(json.dumps({"moves": {"Westpac": [OLDER]}}), encoding="utf-8")
            new.write_text(json.dumps({"moves": {"Westpac": [OLDER, MOVE]}, "held": {}}), encoding="utf-8")
            code, text = run(new, "--previous", old, "--site", "https://example.com/")
            self.assertEqual(code, 0)
            self.assertIn("| Westpac | −0.25 |", text)
            self.assertNotIn("+0.25", text)  # the older move is not news
            self.assertEqual(run(new, "--previous", old, "--title"), (0, "Variable rates moved: Westpac (refresh of 2026-12-22)\n"))
            # Nothing new: nothing printed, so the workflow opens no issue.
            self.assertEqual(run(new, "--previous", new), (0, ""))
            self.assertEqual(run(old, "--previous", new, "--title"), (0, ""))
            # The shared list is added when it can be read, and left out when it cannot.
            check = Path(folder) / "check.json"
            check.write_text(json.dumps(SHARED), encoding="utf-8")
            self.assertIn("| Westpac | Owner occ. P&I | 8.77% |", run(new, "--previous", old, "--shared", check)[1])
            check.write_text("", encoding="utf-8")
            self.assertNotIn("Shared reference rates", run(new, "--previous", old, "--shared", check)[1])
            self.assertNotIn("Shared reference rates", run(new, "--previous", old, "--shared", Path(folder) / "none.json")[1])
            self.assertEqual(run(new, "--previous", old, "--title", "--shared", check)[1], "Variable rates moved: Westpac (refresh of 2026-12-22)\n")
            # A previous file that is missing counts as no record; a new file that is missing is an error.
            self.assertIn("+0.25", run(new, "--previous", Path(folder) / "none.json")[1])
            self.assertEqual(run(Path(folder) / "none.json"), (1, ""))


if __name__ == "__main__":
    unittest.main()
