import contextlib
import io
import tempfile
import http.client
import unittest
import urllib.error
from datetime import date
from pathlib import Path
from unittest import mock

from rates import references
from rates.references import Cell, Source, Unreadable, fetch, page_cells, read_page, refresh, report, robots_allow

TODAY = date(2026, 12, 22)

# Small pages in the shape of the lenders' own, written for these tests.
WESTPAC = """
<html><head><style>td { color: red }</style><script>var rate = "1.11% p.a.";</script></head><body>
<h2>Owner occupied</h2>
<table>
  <tr><th>Term</th><th>Interest rate</th><th>Comparison rate</th></tr>
  <tr><td>Flexi First Rate</td><td>8.68% p.a.</td><td>8.69% p.a.</td></tr>
  <tr><td>Flexi First Interest Only Rate</td><td>9.27%&nbsp;p.a.</td><td>8.97% p.a.</td></tr>
  <tr><td>Rocket  Variable
      Rate</td><td><strong>9.58% p.a.</strong></td><td>9.72% p.a.</td></tr>
  <tr><td>Rocket Interest Only Rate</td><td>10.17% p.a.</td><td>10.0% p.a.</td></tr>
</table>
<!-- <td>Rocket Investment Rate</td><td>1.23% p.a.</td> -->
<table>
  <tr><td>Flexi First Investment Rate</td><td>9.23% p.a.</td><td>9.24% p.a.</td></tr>
  <tr><td>Flexi First Interest Only Invest Rate</td><td>9.49% p.a.</td><td>9.43% p.a.</td></tr>
  <tr><td>Rocket Investment Rate</td><td>10.13% p.a.</td><td>10.27% p.a.</td></tr>
  <tr><td>Rocket Interest Only Invest Rate</td><td>10.39% p.a.</td><td>10.45% p.a.</td></tr>
</table>
</body></html>
"""

COMMBANK = """
<h3>Owner Occupier</h3>
<table>
  <tr><th>Product name</th><th>Current Principal &amp; Interest Reference Rate^</th>
      <th>Reference Rate effective from 13 Nov 2026^</th>
      <th>Current Interest Only Reference Rate^</th><th>Reference Rate effective from 13 Nov 2026^</th></tr>
  <tr><td>Standard Variable Rate</td><td>9.05% p.a.</td><td>9.30% p.a.</td><td>9.54% p.a.</td><td>9.79% p.a.</td></tr>
  <tr><td>No Fee (Off sale)</td><td>8.35% p.a.</td><td>8.60% p.a.</td><td>8.84% p.a.</td><td>9.09% p.a.</td></tr>
  <tr><td>Line of Credit (Off sale)</td><td>N/A</td><td>N/A</td><td>10.53% p.a.</td><td>10.78% p.a.</td></tr>
</table>
<h3>Investment</h3>
<table>
  <tr><th>Product name</th><th>Current Principal &amp; Interest Reference Rate^</th>
      <th>Reference Rate effective from 13 Nov 2026^</th>
      <th>Current Interest Only Reference Rate^</th><th>Reference Rate effective from 13 Nov 2026^</th></tr>
  <tr><td>Standard Variable Rate</td><td>9.63% p.a.</td><td>9.88% p.a.</td><td>9.89% p.a.</td><td>10.14% p.a.</td></tr>
</table>
<p>Investment in your future.</p>
"""

ANZ = """
<table>
  <tr><th>Loan type</th><th>Change</th><th>Index rate from 13 November 2026</th><th>Comparison rate</th></tr>
  <tr><td>ANZ Standard Variable Home Loan Index Rate</td><td>+0.25% p.a.</td><td>9.14% p.a.</td><td>9.14% p.a.</td></tr>
  <tr><td>ANZ Standard Variable Home Loan Interest Only Index Rate</td><td>-0.10% p.a.</td><td>9.69% p.a.</td><td>9.40% p.a.</td></tr>
</table>
"""

TABLE = """lender,product,OO_PI,OO_IO,INV_PI,INV_IO,updated,source
ING BANK (Australia) Ltd,,8.9,9.3,9.62,9.97,2026-12-15,https://ing.example/rates
"Smith, Jones & Co",,9,,,,2026-12-15,
Westpac,,9.33,9.92,9.88,10.14,2026-12-15,https://westpac.example/reference-rates
Westpac,Flexi First,8.68,9.27,9.23,9.49,2026-12-15,https://westpac.example/reference-rates
Westpac,Older Product,8,,,,2026-12-15,
"""


def pages(**by_host):
    """A loader for refresh(): the page of each lender, by a word of its address."""

    def load(url):
        for word, page in by_host.items():
            if word in url:
                if isinstance(page, Exception):
                    raise page
                return page
        raise Unreadable("no such page in this test")

    return load


def by_who(outcomes):
    return {o.who: o for o in outcomes}


def source(name):
    return next(s for s in references.SOURCES if s.lender == name)


class ReadPageTest(unittest.TestCase):
    def test_cells_are_the_text_between_tags(self):
        cells = page_cells(WESTPAC)
        self.assertIn("Rocket Variable Rate", cells)  # spaces and line breaks put together
        self.assertIn("9.27% p.a.", cells)  # &nbsp; is a space
        self.assertNotIn("1.23% p.a.", cells)  # in a comment
        self.assertFalse(any("1.11" in cell or "color" in cell for cell in cells))  # script and style

    def test_the_first_figure_after_each_label(self):
        found = read_page(source("Westpac"), WESTPAC, TODAY)
        self.assertEqual([found["", kind] for kind in references.KINDS], [9.58, 10.17, 10.13, 10.39])
        self.assertEqual([found["Flexi First", kind] for kind in references.KINDS], [8.68, 9.27, 9.23, 9.49])

    def test_a_signed_figure_is_the_change_not_the_rate(self):
        found = read_page(source("ANZ"), ANZ, TODAY)
        self.assertEqual(found["", "OO_PI"], 9.14)
        self.assertEqual(found["", "OO_IO"], 9.69)
        self.assertIsInstance(found["", "INV_PI"], Unreadable)
        self.assertIn("is not on the page", str(found["", "INV_PI"]))

    def test_a_label_is_read_in_its_part_of_the_page(self):
        found = read_page(source("CommBank"), COMMBANK, TODAY)
        self.assertEqual([found["", kind] for kind in references.KINDS], [9.30, 9.79, 9.88, 10.14])
        self.assertEqual((found["No Fee", "OO_PI"], found["No Fee", "OO_IO"]), (8.60, 9.09))
        # Under "Investment" this page has no such line: not the owner occupier's figure.
        self.assertIn('under "Investment"', str(found["No Fee", "INV_PI"]))

    def test_the_effective_column_counts_once_its_date_has_come(self):
        before = read_page(source("CommBank"), COMMBANK, date(2026, 11, 12))
        self.assertEqual([before["", kind] for kind in references.KINDS], [9.05, 9.54, 9.63, 9.89])
        on_the_day = read_page(source("CommBank"), COMMBANK, date(2026, 11, 13))
        self.assertEqual(on_the_day["", "OO_PI"], 9.30)

    def test_a_page_with_no_effective_date_is_not_guessed(self):
        page = COMMBANK.replace("effective from 13 Nov 2026", "effective soon")
        found = read_page(source("CommBank"), page, TODAY)
        self.assertIn("effective from", str(found["", "OO_PI"]))
        two_dates = COMMBANK.replace("effective from 13 Nov 2026", "effective from 20 Nov 2026", 1)
        self.assertIsInstance(read_page(source("CommBank"), two_dates, TODAY)["", "OO_PI"], Unreadable)

    def test_a_missing_part_of_the_page_fails_the_whole_page(self):
        with self.assertRaises(Unreadable):
            read_page(source("CommBank"), COMMBANK.replace("<h3>Investment</h3>", "<h3>Investors</h3>"), TODAY)

    def test_too_few_figures_or_two_different_ones_are_not_read(self):
        one = Source("X", "https://x.example/", {"": {"OO_PI": Cell("Home Rate", 2)}})
        self.assertIn("1 figures", str(read_page(one, "<td>Home Rate</td><td>9.1%</td><td>n/a</td><td>9.2%</td>", TODAY)["", "OO_PI"]))
        twice = Source("X", "https://x.example/", {"": {"OO_PI": Cell("Home Rate")}})
        page = "<td>Home Rate</td><td>9.1%</td><p>and</p><td>Home Rate</td><td>9.35%</td>"
        self.assertIn("different figures", str(read_page(twice, page, TODAY)["", "OO_PI"]))
        self.assertEqual(read_page(twice, page.replace("9.35", "9.10"), TODAY)["", "OO_PI"], 9.1)

    def test_every_source_is_a_lender_with_four_kinds_a_line(self):
        self.assertEqual(len({s.lender for s in references.SOURCES}), len(references.SOURCES))
        for s in references.SOURCES:
            self.assertTrue(s.url.startswith("https://"), s.lender)
            self.assertNotIn(s.lender, references.BY_HAND)
            for product, kinds in s.rows.items():
                self.assertEqual(tuple(kinds), references.KINDS, (s.lender, product))
                self.assertTrue(all(cell.section in (None, *s.sections) for cell in kinds.values()))


class RefreshTest(unittest.TestCase):
    def test_changed_figures_are_written_with_the_day(self):
        new, outcomes = refresh(TABLE, TODAY, pages(westpac=WESTPAC))
        self.assertEqual(
            new.splitlines()[3:5],
            [
                "Westpac,,9.58,10.17,10.13,10.39,2026-12-22,https://westpac.example/reference-rates",
                "Westpac,Flexi First,8.68,9.27,9.23,9.49,2026-12-15,https://westpac.example/reference-rates",
            ],
        )
        found = by_who(outcomes)
        self.assertEqual(found["Westpac"].status, "changed")
        self.assertEqual(found["Westpac"].moves[0], ("OO_PI", 9.33, 9.58))
        self.assertEqual(found["Westpac (Flexi First)"].status, "same")
        # Every other line is as it was, quoting included.
        old_lines, new_lines = TABLE.splitlines(), new.splitlines()
        self.assertEqual([line for i, line in enumerate(new_lines) if i != 3], [line for i, line in enumerate(old_lines) if i != 3])
        self.assertTrue(new.endswith("\n"))

    def test_nothing_changed_leaves_the_file_alone(self):
        page = WESTPAC.replace("9.58", "9.33").replace("10.17", "9.92").replace("10.13", "9.88").replace("10.39", "10.14")
        with_crlf = TABLE.replace("\n", "\r\n")
        new, outcomes = refresh(with_crlf, TODAY, pages(westpac=page))
        self.assertIs(new, with_crlf)
        self.assertEqual(by_who(outcomes)["Westpac"].status, "same")

    def test_lines_without_a_page_are_left_to_be_kept_by_hand(self):
        new, outcomes = refresh(TABLE, TODAY, pages(westpac=WESTPAC))
        found = by_who(outcomes)
        self.assertEqual(found["ING BANK (Australia) Ltd"].status, "by hand")
        self.assertIn("script", found["ING BANK (Australia) Ltd"].why)
        self.assertEqual(found["Smith, Jones & Co"].why, "no page this program knows")
        self.assertEqual(found["Westpac (Older Product)"].status, "by hand")
        self.assertIn("ING BANK (Australia) Ltd,,8.9,9.3,9.62,9.97,2026-12-15", new)

    def test_a_page_that_cannot_be_fetched_changes_nothing(self):
        new, outcomes = refresh(TABLE, TODAY, pages(westpac=Unreadable("the site refused (HTTP 403)")))
        self.assertIs(new, TABLE)
        found = by_who(outcomes)
        self.assertEqual((found["Westpac"].status, found["Westpac"].why), ("failed", "the site refused (HTTP 403)"))
        self.assertEqual(found["Westpac (Flexi First)"].status, "failed")

    def test_a_line_is_written_whole_or_not_at_all(self):
        page = WESTPAC.replace("Rocket Interest Only Invest Rate", "Rocket IO Invest Rate")
        new, outcomes = refresh(TABLE, TODAY, pages(westpac=page))
        self.assertIs(new, TABLE)
        found = by_who(outcomes)
        self.assertEqual(found["Westpac"].status, "failed")
        self.assertIn("Rocket Interest Only Invest Rate", found["Westpac"].why)
        self.assertEqual(found["Westpac"].moves, [])
        self.assertEqual(found["Westpac (Flexi First)"].status, "same")

    def test_a_figure_that_does_not_look_right_is_not_written(self):
        far = refresh(TABLE, TODAY, pages(westpac=WESTPAC.replace("9.58", "10.58")))
        self.assertIs(far[0], TABLE)
        self.assertIn("more than 1 from the 9.33% in the table", by_who(far[1])["Westpac"].why)
        low = refresh(TABLE.replace("Westpac,,9.33", "Westpac,,1.2"), TODAY, pages(westpac=WESTPAC.replace("9.58", "0.25")))
        self.assertIn("not a reference rate", by_who(low[1])["Westpac"].why)

    def test_a_kind_the_table_leaves_blank_stays_blank(self):
        table = TABLE.replace("Westpac,,9.33,9.92,9.88,10.14", "Westpac,,9.33,,,")
        new, outcomes = refresh(table, TODAY, pages(westpac=WESTPAC.replace("Rocket Investment Rate", "Gone")))
        self.assertIn("Westpac,,9.58,,,,2026-12-22,", new)
        self.assertEqual(by_who(outcomes)["Westpac"].moves, [("OO_PI", 9.33, 9.58)])

    def test_a_line_read_unchanged_for_four_weeks_is_dated_again(self):
        table = TABLE.replace("Westpac,,9.33,9.92,9.88,10.14,2026-12-15", "Westpac,,9.58,10.17,10.13,10.39,2026-11-24")
        new, outcomes = refresh(table, TODAY, pages(westpac=WESTPAC))
        self.assertEqual(by_who(outcomes)["Westpac"].status, "confirmed")
        self.assertIn("Westpac,,9.58,10.17,10.13,10.39,2026-12-22,", new)
        # Twenty-seven days is not yet four weeks, and a line with no date is dated at once.
        almost = refresh(table.replace("2026-11-24", "2026-11-25"), TODAY, pages(westpac=WESTPAC))
        self.assertEqual(by_who(almost[1])["Westpac"].status, "same")
        undated = refresh(table.replace("2026-11-24", ""), TODAY, pages(westpac=WESTPAC))
        self.assertIn("Westpac,,9.58,10.17,10.13,10.39,2026-12-22,", undated[0])

    def test_an_unchanged_page_is_not_believed_right_after_the_lender_moved(self):
        table = TABLE.replace("Westpac,,9.33,9.92,9.88,10.14,2026-12-15", "Westpac,,9.58,10.17,10.13,10.39,2026-11-24")
        recent = {"Westpac": [{"on": "2026-10-06", "OO_PI": 0.25}, {"on": "2026-12-15", "OO_PI": 0.25}]}
        new, outcomes = refresh(table, TODAY, pages(westpac=WESTPAC), moves=recent)
        self.assertIs(new, table)
        self.assertEqual(by_who(outcomes)["Westpac"].status, "same")
        # Two weeks after the move the page has had its time; so has a move before the entry.
        settled = {"Westpac": [{"on": "2026-12-08", "OO_PI": 0.25}], "ANZ": [{"on": "2026-12-21"}]}
        self.assertEqual(by_who(refresh(table, TODAY, pages(westpac=WESTPAC), moves=settled)[1])["Westpac"].status, "confirmed")
        for odd in ({"Westpac": "moved"}, {"Westpac": [None, {"on": "soon"}]}, []):
            self.assertEqual(by_who(refresh(table, TODAY, pages(westpac=WESTPAC), moves=odd)[1])["Westpac"].status, "confirmed")
        # A changed figure is written whatever the record says.
        changed = refresh(TABLE, TODAY, pages(westpac=WESTPAC), moves=recent)
        self.assertEqual(by_who(changed[1])["Westpac"].status, "changed")

    def test_a_file_that_is_not_the_table_is_refused(self):
        with self.assertRaises(ValueError):
            refresh("", TODAY, pages())
        with self.assertRaisesRegex(ValueError, "updated"):
            refresh("lender,OO_PI,OO_IO,INV_PI,INV_IO\nWestpac,9,9,9,9\n", TODAY, pages())

    def test_a_table_without_a_product_column_is_read(self):
        old = "lender,OO_PI,OO_IO,INV_PI,INV_IO,updated,source\nWestpac,9.33,9.92,9.88,10.14,2026-12-15,\n"
        new, _ = refresh(old, TODAY, pages(westpac=WESTPAC))
        self.assertEqual(new.splitlines()[1], "Westpac,9.58,10.17,10.13,10.39,2026-12-22,")


class ReportTest(unittest.TestCase):
    def test_the_report_says_what_changed_and_what_to_look_at(self):
        page = WESTPAC.replace("Flexi First Rate", "Flexi Rate")
        _, outcomes = refresh(TABLE, TODAY, pages(westpac=page))
        text = report(outcomes, TODAY)
        self.assertIn("(2026-12-22)", text)
        self.assertIn("- Westpac: owner occ. P&I 9.33% → 9.58%, owner occ. IO 9.92% → 10.17%", text)
        self.assertIn('- Westpac (Flexi First): "Flexi First Rate" is not on the page', text)
        self.assertIn("- ING BANK (Australia) Ltd: the page fills in its figures with a script", text)
        self.assertIn("- Smith, Jones & Co: no page this program knows", text)
        self.assertNotIn("Read, no change", text)

    def test_unchanged_lines_are_named_on_one_line(self):
        page = WESTPAC.replace("9.58", "9.33").replace("10.17", "9.92").replace("10.13", "9.88").replace("10.39", "10.14")
        _, outcomes = refresh(TABLE, TODAY, pages(westpac=page))
        self.assertIn("Read, no change: Westpac, Westpac (Flexi First).", report(outcomes, TODAY))
        _, later = refresh(TABLE, date(2027, 1, 12), pages(westpac=page))
        self.assertIn("Read, no change, and dated today: Westpac, Westpac (Flexi First).", report(later, date(2027, 1, 12)))
        self.assertIn("no lines", report([], TODAY))


ROBOTS = """# a comment
User-agent: SomeBot
Disallow: /

User-agent: *

Disallow: /private/
Disallow: /docs/secure   # closed
Allow: /private/rates/
Disallow: /*.pdf$
Sitemap: https://x.example/sitemap.xml
"""


class RobotsTest(unittest.TestCase):
    def test_the_star_group_applies_and_blank_lines_do_not_end_it(self):
        self.assertTrue(robots_allow(ROBOTS, "/home-loans/reference-rates"))
        self.assertFalse(robots_allow(ROBOTS, "/private/notes"))
        self.assertFalse(robots_allow(ROBOTS, "/docs/secure/documents/rates.html"))

    def test_the_longest_rule_wins_and_patterns_are_read(self):
        self.assertTrue(robots_allow(ROBOTS, "/private/rates/table"))
        self.assertFalse(robots_allow(ROBOTS, "/files/rates.pdf"))
        self.assertTrue(robots_allow(ROBOTS, "/files/rates.pdf.html"))

    def test_a_group_for_this_program_replaces_the_star_group(self):
        mine = ROBOTS + f"\nUser-agent: OtherBot\nUser-agent: {references.ROBOT_NAME.upper()}\nDisallow: /home-loans/\n"
        self.assertFalse(robots_allow(mine, "/home-loans/reference-rates"))
        self.assertTrue(robots_allow(mine, "/private/notes"))

    def test_no_rules_means_allowed(self):
        self.assertTrue(robots_allow("", "/anything"))
        self.assertTrue(robots_allow("User-agent: *\nDisallow:\n", "/anything"))
        self.assertTrue(robots_allow("<html>Access denied</html>", "/anything"))


def http_error(code):
    return urllib.error.HTTPError("https://x.example/", code, "no", None, None)


class FetchTest(unittest.TestCase):
    def test_the_page_is_fetched_when_robots_allows(self):
        asked = []

        def get(url):
            asked.append(url)
            return ROBOTS.encode() if url.endswith("/robots.txt") else "<td>café</td>".encode()

        self.assertEqual(fetch("https://x.example/home-loans/rates", get), "<td>café</td>")
        self.assertEqual(asked, ["https://x.example/robots.txt", "https://x.example/home-loans/rates"])

    def test_a_page_robots_closes_is_not_fetched(self):
        asked = []

        def get(url):
            asked.append(url)
            return ROBOTS.encode()

        with self.assertRaisesRegex(Unreadable, "robots.txt closes"):
            fetch("https://x.example/docs/secure/rates.html", get)
        self.assertEqual(asked, ["https://x.example/robots.txt"])

    def test_no_robots_file_is_no_rule_but_a_refusal_is_a_no(self):
        def none(url):
            if url.endswith("/robots.txt"):
                raise http_error(404)
            return b"page"

        self.assertEqual(fetch("https://x.example/rates", none), "page")

        def refused(url):
            raise http_error(403)

        with self.assertRaisesRegex(Unreadable, r"robots.txt \(HTTP 403\)"):
            fetch("https://x.example/rates", refused)

    def test_failures_say_why(self):
        def refused_page(url):
            if url.endswith("/robots.txt"):
                return b""
            raise http_error(403)

        with self.assertRaisesRegex(Unreadable, r"the site refused \(HTTP 403\)"):
            fetch("https://x.example/rates", refused_page)

        def down(url):
            raise TimeoutError("timed out")

        with self.assertRaisesRegex(Unreadable, "timed out"):
            fetch("https://x.example/rates", down)

        def cut_off(url):
            raise http.client.IncompleteRead(b"<td>")

        with self.assertRaises(Unreadable):  # one bad page must not stop the other lenders
            fetch("https://x.example/rates", cut_off)

        def huge(url):
            return b"" if url.endswith("/robots.txt") else b"x" * (references.MAX_BYTES + 1)

        with self.assertRaisesRegex(Unreadable, "larger"):
            fetch("https://x.example/rates", huge)


class MainTest(unittest.TestCase):
    def run_main(self, table, *args, page=WESTPAC):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "reference-rates.csv"
            path.write_text(table, encoding="utf-8")
            extra = [a.replace("TMP", tmp) for a in args]
            out = io.StringIO()
            with mock.patch.object(references, "fetch", pages(westpac=page)), contextlib.redirect_stdout(out):
                code = references.main([str(path), "--today", "2026-12-22", *extra])
            report_path = Path(tmp) / "report.md"
            return code, path.read_text(encoding="utf-8"), out.getvalue(), report_path.read_text(encoding="utf-8") if report_path.exists() else None

    def test_the_file_is_rewritten_and_the_report_printed(self):
        code, text, printed, saved = self.run_main(TABLE, "--report", "TMP/report.md")
        self.assertEqual(code, 0)
        self.assertIn("Westpac,,9.58,10.17,10.13,10.39,2026-12-22,", text)
        self.assertIn("- Westpac: owner occ. P&I 9.33% → 9.58%", printed)
        self.assertEqual(saved.strip(), printed.strip())

    def test_a_dry_run_leaves_the_file_alone(self):
        code, text, printed, _ = self.run_main(TABLE, "--dry-run")
        self.assertEqual((code, text), (0, TABLE))
        self.assertIn("9.33% → 9.58%", printed)

    def test_a_file_that_is_not_the_table_is_an_error(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code, text, _, _ = self.run_main("hello\n")
        self.assertEqual((code, text), (1, "hello\n"))
        self.assertIn("no lender", err.getvalue())

    def test_the_record_of_moves_is_read_from_the_rates_file(self):
        table = TABLE.replace("Westpac,,9.33,9.92,9.88,10.14,2026-12-15", "Westpac,,9.58,10.17,10.13,10.39,2026-11-24")
        with tempfile.TemporaryDirectory() as tmp:
            rates = Path(tmp) / "rates.json"
            rates.write_text('{"moves": {"Westpac": [{"on": "2026-12-15", "OO_PI": 0.25}]}}', encoding="utf-8")
            code, text, _, _ = self.run_main(table, "--rates", str(rates))
            self.assertEqual((code, text), (0, table))
            rates.write_text("not json", encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()) as err:
                code, text, _, _ = self.run_main(table, "--rates", str(rates))
            self.assertIn("going on without", err.getvalue())
            self.assertIn("Westpac,,9.58,10.17,10.13,10.39,2026-12-22,", text)


class SharedTableTest(unittest.TestCase):
    def test_every_line_of_the_shared_table_is_read_or_named_as_kept_by_hand(self):
        table = (Path(__file__).parent.parent / "site" / "data" / "reference-rates.csv").read_text(encoding="utf-8")
        new, outcomes = refresh(table, TODAY, pages())  # every page fails: nothing is fetched
        self.assertIs(new, table)
        self.assertTrue(outcomes)
        for outcome in outcomes:
            if outcome.status == "by hand":
                self.assertIn(outcome.lender, references.BY_HAND, outcome.who)
            else:
                self.assertEqual(outcome.status, "failed", outcome.who)


if __name__ == "__main__":
    unittest.main()
