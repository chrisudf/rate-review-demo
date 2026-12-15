import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from rates.build import build, main, read_previous
from rates.moves import earlier_rows, hold_rates, merge_moves, rate_moves


def row(product, rate, purpose="OO", repayment="PI", brand="Zed Bank", kind="VARIABLE", lvr=(0.0, 80.0)):
    return {
        "brand": brand,
        "productId": product,
        "type": kind,
        "rate": rate,
        "purpose": purpose,
        "repayment": repayment,
        "lvrMin": lvr[0],
        "lvrMax": lvr[1],
        "balMin": None,
        "balMax": None,
    }


def book(shift=0.0, **only):
    """Four products, each with the four kinds of loan; `only` shifts single products."""
    rows = []
    for n, base in enumerate([6.09, 6.24, 6.39, 6.74]):
        product = f"p{n}"
        for purpose, repayment, extra in [("OO", "PI", 0), ("OO", "IO", 0.3), ("INV", "PI", 0.25), ("INV", "IO", 0.55)]:
            rows.append(row(product, round(base + extra + shift + only.get(product, 0), 2), purpose, repayment))
    return rows


class RateMovesTest(unittest.TestCase):
    def test_every_variable_rate_moving_by_the_same_amount_is_a_move(self):
        self.assertEqual(
            rate_moves(book(), book(-0.25)),
            {"Zed Bank": {"OO_PI": -0.25, "OO_IO": -0.25, "INV_PI": -0.25, "INV_IO": -0.25}},
        )

    def test_no_change_and_a_single_product_repriced_are_not_moves(self):
        self.assertEqual(rate_moves(book(), book()), {})
        self.assertEqual(rate_moves(book(), book(p0=-0.1)), {})

    def test_a_product_repriced_on_top_of_a_move_does_not_hide_it(self):
        self.assertEqual(rate_moves(book(), book(0.25, p3=-0.1))["Zed Bank"]["OO_PI"], 0.25)

    def test_each_kind_of_loan_is_judged_on_its_own(self):
        old = book()
        new = [{**r, "rate": round(r["rate"] + 0.2, 2)} if r["purpose"] == "INV" else r for r in old]
        self.assertEqual(rate_moves(old, new), {"Zed Bank": {"INV_PI": 0.2, "INV_IO": 0.2}})

    def test_fixed_rates_and_new_or_dropped_products_are_left_out(self):
        old = book() + [row("fixed", 5.99, kind="FIXED"), row("gone", 6.5)]
        new = book(-0.25) + [row("fixed", 6.49, kind="FIXED"), row("new", 5.5)]
        self.assertEqual(rate_moves(old, new)["Zed Bank"]["OO_PI"], -0.25)

    def test_a_kind_with_few_rows_follows_the_lender_as_a_whole(self):
        # One interest-only product beside three P&I ones.
        old = [row("a", 6.1), row("b", 6.3), row("c", 6.5), row("a", 6.6, repayment="IO")]
        down = [{**r, "rate": round(r["rate"] - 0.25, 2)} for r in old]
        self.assertEqual(rate_moves(old, down), {"Zed Bank": {"OO_PI": -0.25, "OO_IO": -0.25}})
        # The lone IO rate staying put, or moving by something else, is not carried along.
        kept = [r if r["repayment"] == "IO" else d for r, d in zip(old, down)]
        self.assertEqual(rate_moves(old, kept), {"Zed Bank": {"OO_PI": -0.25}})
        # And two rates are too few to say anything.
        self.assertEqual(rate_moves(old[:2], down[:2]), {})

    def test_several_rates_for_the_same_borrower_pair_up_in_order(self):
        old = [row("a", 6.1), row("a", 6.4), row("a", 7.9), row("b", 6.2)]
        new = [row("a", 7.65), row("a", 5.85), row("a", 6.15), row("b", 5.95)]
        self.assertEqual(rate_moves(old, new), {"Zed Bank": {"OO_PI": -0.25}})
        # A different number of them cannot be paired: those rates are left out.
        self.assertEqual(rate_moves(old, new[1:]), {})

    def test_lenders_are_kept_apart(self):
        old = book() + [{**r, "brand": "Other"} for r in book()]
        new = book(-0.25) + [{**r, "brand": "Other"} for r in book()]
        self.assertEqual(list(rate_moves(old, new)), ["Zed Bank"])


class MergeMovesTest(unittest.TestCase):
    def test_a_move_is_added_to_the_record_with_both_days(self):
        history = {"Zed Bank": [{"on": "2026-11-10", "since": "2026-11-03", "OO_PI": 0.25}]}
        merged = merge_moves(history, {"Zed Bank": {"OO_PI": -0.25}, "Aaa": {"INV_IO": 0.1}}, "2026-12-22", "2026-12-15")
        self.assertEqual(list(merged), ["Aaa", "Zed Bank"])
        self.assertEqual(merged["Aaa"], [{"on": "2026-12-22", "since": "2026-12-15", "INV_IO": 0.1}])
        self.assertEqual([m["on"] for m in merged["Zed Bank"]], ["2026-11-10", "2026-12-22"])

    def test_old_moves_fall_off_and_unreadable_ones_are_dropped(self):
        history = {
            "Zed Bank": [{"on": "2024-12-01", "OO_PI": 0.25}, {"on": "2026-01-06", "OO_PI": -0.25}],
            "Gone": [{"on": "2023-05-02", "OO_PI": 0.25}],
            "Odd": [{"on": "soon", "OO_PI": 0.25}, {"on": "2026-06-02"}, "x"],
            "Worse": "x",
        }
        self.assertEqual(merge_moves(history, {}, "2026-12-22", "2026-12-15"), {"Zed Bank": [{"on": "2026-01-06", "OO_PI": -0.25}]})
        self.assertEqual(merge_moves(None, {}, "2026-12-22", None), {})
        self.assertEqual(merge_moves(["x"], {"Zed Bank": {"OO_PI": 0.1}}, "2026-12-22", None), {"Zed Bank": [{"on": "2026-12-22", "OO_PI": 0.1}]})

    def test_a_lender_compared_with_held_rates_has_its_own_earlier_day(self):
        found = {"Zed Bank": {"OO_PI": -0.25}, "Aaa": {"OO_PI": -0.25}}
        merged = merge_moves(None, found, "2026-12-29", "2026-12-22", since_by={"Zed Bank": "2026-12-15"})
        self.assertEqual(merged["Zed Bank"][0]["since"], "2026-12-15")
        self.assertEqual(merged["Aaa"][0]["since"], "2026-12-22")


def product(name, rate):
    return {
        "productId": name,
        "name": name,
        "productCategory": "RESIDENTIAL_MORTGAGES",
        "lendingRates": [{"lendingRateType": "VARIABLE", "rate": str(rate / 100), "loanPurpose": "OWNER_OCCUPIED", "repaymentType": "PRINCIPAL_AND_INTEREST"}],
    }


def raw(shift=0.0):
    return [{"brand": "Zed Bank", "error": None, "products": [product(f"p{n}", round(base + shift, 2)) for n, base in enumerate([6.09, 6.24, 6.39])]}]


def down(error="HTTP 502"):
    return [{"brand": "Zed Bank", "error": error, "products": []}]


class HoldRatesTest(unittest.TestCase):
    def test_an_unreachable_lender_keeps_its_last_rates_until_it_is_back(self):
        first = build(raw(), "2026-12-15T06:00:00+00:00")
        self.assertEqual(first["held"], {})
        second = build(down(), "2026-12-22T06:00:00+00:00", first)
        self.assertEqual(second["rows"], [])
        self.assertEqual(second["held"]["Zed Bank"]["on"], "2026-12-15")
        self.assertEqual(
            second["held"]["Zed Bank"]["rows"][0],
            {"productId": "p0", "purpose": "OO", "repayment": "PI", "lvrMin": None, "lvrMax": None, "balMin": None, "balMax": None, "rate": 6.09},
        )
        self.assertEqual(second["moves"], {})
        # Still down a week later: the same rates, with the day they were seen.
        third = build(down(), "2026-12-29T06:00:00+00:00", second)
        self.assertEqual(third["held"], second["held"])
        # Back, 0.25 lower: the move is seen, dated from the last build that had the lender.
        fourth = build(raw(-0.25), "2027-01-05T06:00:00+00:00", third)
        self.assertEqual(fourth["moves"], {"Zed Bank": [{"on": "2027-01-05", "since": "2026-12-15", "OO_PI": -0.25}]})
        self.assertEqual(fourth["held"], {})
        # Back with the same rates: nothing to record, nothing held.
        same = build(raw(), "2027-01-05T06:00:00+00:00", third)
        self.assertEqual((same["moves"], same["held"]), ({}, {}))

    def test_what_is_not_held(self):
        first = build(raw(), "2026-12-15T06:00:00+00:00")
        # No error: the lender withdrew its rates, it did not fail.
        self.assertEqual(build(down(error=None), "2026-12-22T06:00:00+00:00", first)["held"], {})
        # Never had rates.
        self.assertEqual(build(down(), "2026-12-22T06:00:00+00:00", build(down(), "2026-12-15T06:00:00+00:00"))["held"], {})
        self.assertEqual(build(down(), "2026-12-15T06:00:00+00:00")["held"], {})
        # An error on a product the lender did not have before, the rest fetched.
        partial = [{**raw()[0], "error": "detail p9: HTTP 500"}]
        self.assertEqual(build(partial, "2026-12-22T06:00:00+00:00", first)["held"], {})
        # Fixed rates are not part of it.
        rows = [row("a", 6.1), row("f", 5.9, kind="FIXED")]
        held = hold_rates({"fetchedAt": "2026-12-15T06:00:00+00:00", "rows": rows}, {"Zed Bank": set()}, "2026-12-22")
        self.assertEqual([r["productId"] for r in held["Zed Bank"]["rows"]], ["a"])
        self.assertEqual(hold_rates(None, {"Zed Bank": set()}, "2026-12-22"), {})

    def test_rates_are_held_for_180_days(self):
        held = {"Zed Bank": {"on": "2026-06-30", "rows": [{"productId": "a", "purpose": "OO", "repayment": "PI", "rate": 6.1}]}}
        previous = {"fetchedAt": "2026-12-15T06:00:00+00:00", "rows": [], "held": held}
        kept = hold_rates(previous, {"Zed Bank": set()}, "2026-12-22")  # day 175
        self.assertEqual((kept["Zed Bank"]["on"], kept["Zed Bank"]["rows"][0]["rate"]), ("2026-06-30", 6.1))
        self.assertEqual(hold_rates(previous, {"Zed Bank": set()}, "2026-12-29"), {})  # day 182

    def test_held_rates_that_cannot_be_read_are_ignored(self):
        for held in ("x", {"Zed Bank": "x"}, {"Zed Bank": {"on": "soon", "rows": [{"rate": 6}]}}, {"Zed Bank": {"on": "2026-12-15", "rows": ["x"]}}):
            self.assertEqual(earlier_rows({"rows": [], "held": held}), ([], {}))
        # Held rates are set aside once the lender has rates of its own again.
        previous = {"rows": [row("a", 6.1)], "held": {"Zed Bank": {"on": "2026-12-01", "rows": [{"productId": "a", "rate": 6.6}]}}}
        self.assertEqual(earlier_rows(previous), ([row("a", 6.1)], {}))
        self.assertEqual(earlier_rows(None), ([], {}))


def some(shift=0.0, missing=("p1",), error="detail p1: HTTP 500"):
    """The lender answered, but the detail of some products failed."""
    entry = raw(shift)[0]
    return [{**entry, "error": error, "products": [p for p in entry["products"] if p["productId"] not in missing]}]


class HoldProductsTest(unittest.TestCase):
    def test_a_product_that_fails_keeps_its_last_rates_while_the_rest_are_compared(self):
        first = build(raw(), "2026-12-15T06:00:00+00:00")
        second = build(some(), "2026-12-22T06:00:00+00:00", first)
        self.assertEqual([r["productId"] for r in second["rows"]], ["p0", "p2"])
        self.assertEqual(second["held"]["Zed Bank"]["on"], "2026-12-15")
        self.assertEqual([(r["productId"], r["rate"]) for r in second["held"]["Zed Bank"]["rows"]], [("p1", 6.24)])
        # All three are back 0.25 lower: with the held rate there are three to compare, and
        # the move is seen. Without it there would be two, too few to say anything.
        third = build(raw(-0.25), "2026-12-29T06:00:00+00:00", second)
        self.assertEqual(third["moves"], {"Zed Bank": [{"on": "2026-12-29", "since": "2026-12-15", "OO_PI": -0.25}]})
        self.assertEqual(third["held"], {})

    def test_a_held_product_is_dropped_when_the_lender_answers_cleanly_without_it(self):
        first = build(raw(), "2026-12-15T06:00:00+00:00")
        second = build(some(), "2026-12-22T06:00:00+00:00", first)
        withdrawn = build(some(error=None), "2026-12-29T06:00:00+00:00", second)
        self.assertEqual(withdrawn["held"], {})
        # Still failing: still held, with the day it was seen.
        still = build(some(), "2026-12-29T06:00:00+00:00", second)
        self.assertEqual(still["held"], second["held"])

    def test_products_that_fail_in_different_weeks_keep_their_own_days(self):
        first = build(raw(), "2026-12-15T06:00:00+00:00")
        second = build(some(), "2026-12-22T06:00:00+00:00", first)
        third = build(some(missing=("p1", "p2"), error="detail p2: HTTP 500"), "2026-12-29T06:00:00+00:00", second)
        entry = third["held"]["Zed Bank"]
        self.assertEqual(entry["on"], "2026-12-15")
        self.assertEqual([(r["productId"], r.get("on")) for r in entry["rows"]], [("p2", "2026-12-22"), ("p1", None)])
        # Then the whole lender goes down: all three are held, each from its own day.
        fourth = build(down(), "2027-01-05T06:00:00+00:00", third)
        self.assertEqual(
            sorted((r["productId"], r.get("on", fourth["held"]["Zed Bank"]["on"])) for r in fourth["held"]["Zed Bank"]["rows"]),
            [("p0", "2026-12-29"), ("p1", "2026-12-15"), ("p2", "2026-12-22")],
        )
        # Back: compared with all three, dated from the earliest.
        fifth = build(raw(0.1), "2027-01-12T06:00:00+00:00", fourth)
        self.assertEqual(fifth["moves"], {"Zed Bank": [{"on": "2027-01-12", "since": "2026-12-15", "OO_PI": 0.1}]})
        self.assertEqual(fifth["held"], {})

    def test_each_held_rate_runs_out_on_its_own_day(self):
        rate = lambda product, **more: {"productId": product, "purpose": "OO", "repayment": "PI", "rate": 6.1, **more}
        held = {"Zed Bank": {"on": "2026-06-30", "rows": [rate("a"), rate("b", on="2026-12-01")]}}
        previous = {"fetchedAt": "2026-12-22T06:00:00+00:00", "rows": [], "held": held}
        kept = hold_rates(previous, {"Zed Bank": set()}, "2026-12-29")  # "a" is 182 days old
        self.assertEqual(kept["Zed Bank"]["on"], "2026-12-01")
        self.assertEqual([r["productId"] for r in kept["Zed Bank"]["rows"]], ["b"])
        self.assertNotIn("on", kept["Zed Bank"]["rows"][0])

    def test_a_fetched_product_supersedes_what_was_held_for_it(self):
        held = {"Zed Bank": {"on": "2026-12-01", "rows": [{"productId": "a", "rate": 6.6}, {"productId": "b", "rate": 6.9, "on": "2026-12-08"}]}}
        previous = {"fetchedAt": "2026-12-15T06:00:00+00:00", "rows": [row("a", 6.1)], "held": held}
        rows, days = earlier_rows(previous)
        self.assertEqual([(r["productId"], r["rate"]) for r in rows], [("a", 6.1), ("b", 6.9)])
        self.assertEqual(days, {"Zed Bank": "2026-12-08"})
        # Held again: "a" as the build before had it, "b" as it was held.
        again = hold_rates(previous, {"Zed Bank": set()}, "2026-12-22")["Zed Bank"]
        self.assertEqual(again["on"], "2026-12-08")
        self.assertEqual([(r["productId"], r["rate"], r.get("on")) for r in again["rows"]], [("a", 6.1, "2026-12-15"), ("b", 6.9, None)])


class BuildMovesTest(unittest.TestCase):
    def test_the_first_build_has_an_empty_record(self):
        self.assertEqual(build(raw(), "2026-12-15T06:00:00+00:00")["moves"], {})

    def test_a_build_records_moves_since_the_one_before_and_keeps_the_record(self):
        first = build(raw(), "2026-12-15T06:00:00+00:00")
        self.assertEqual(len(first["rows"]), 3)
        second = build(raw(-0.25), "2026-12-22T06:00:00+00:00", first)
        self.assertEqual(second["moves"], {"Zed Bank": [{"on": "2026-12-22", "since": "2026-12-15", "OO_PI": -0.25}]})
        # Nothing moved the week after: the record is carried as it is.
        third = build(raw(-0.25), "2026-12-29T06:00:00+00:00", second)
        self.assertEqual(third["moves"], second["moves"])

    def test_main_reads_the_file_it_is_about_to_replace(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stderr(io.StringIO()):
            out, dump = Path(folder) / "rates.json", Path(folder) / "raw.json"
            self.assertIsNone(read_previous(out))
            dump.write_text(json.dumps(raw()), encoding="utf-8")
            main(["--from-raw", str(dump), "--out", str(out)])
            self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["moves"], {})
            dump.write_text(json.dumps(raw(0.25)), encoding="utf-8")
            main(["--from-raw", str(dump), "--out", str(out)])
            moves = json.loads(out.read_text(encoding="utf-8"))["moves"]
            self.assertEqual([(m["OO_PI"], "since" in m) for m in moves["Zed Bank"]], [(0.25, True)])
            out.write_text("not json", encoding="utf-8")
            self.assertIsNone(read_previous(out))


if __name__ == "__main__":
    unittest.main()
