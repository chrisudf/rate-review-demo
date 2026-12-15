import unittest

from rates.build import build
from rates.normalize import duration_months, excluded_product, name_lvr, product_rows


def rate(**overrides):
    base = {
        "lendingRateType": "VARIABLE",
        "rate": "0.0619",
        "comparisonRate": "0.0624",
        "loanPurpose": "OWNER_OCCUPIED",
        "repaymentType": "PRINCIPAL_AND_INTEREST",
    }
    base.update(overrides)
    return base


def product(name="Basic Home Loan", rates=None, **extra):
    return {"productId": "p1", "name": name, "lendingRates": rates or [rate()], **extra}


class DurationTest(unittest.TestCase):
    def test_years_and_months(self):
        self.assertEqual(duration_months("P2Y"), 24)
        self.assertEqual(duration_months("P36M"), 36)
        self.assertEqual(duration_months("P1Y6M"), 18)

    def test_bad_values(self):
        for value in (None, "", "P", "2Y", "PT5H"):
            self.assertIsNone(duration_months(value), value)


class ExclusionTest(unittest.TestCase):
    def test_restricted_and_non_comparable_products(self):
        for name in (
            "Bridging Loan",
            "Construction Home Loan",
            "Sustainable Upgrades Home Loan",
            "Equity Flex",
            "Flexi First Option Home Loan - Veterans",
            "NAB Defence Force Home Loan",
            "Essential Worker Home Loan",
            "Government Scheme HL",
            "GOVT LOW DEP VARIABLE OOC PI",
            "Clean Energy Home Loan",
            "SMSF Residential Loan",
            "Vacant Land Loan",
        ):
            self.assertTrue(excluded_product(name), name)

    def test_ordinary_products_kept(self):
        for name in ("Digi Home Loan (Owner Occupied)", "Basic Variable", "Queensland Country Home Loan", "Landmark Loan"):
            self.assertFalse(excluded_product(name), name)


class NameLvrTest(unittest.TestCase):
    def test_range_and_cap(self):
        self.assertEqual(name_lvr("Momentum Home Loan 60-80LVR - Owner Occupier"), (60.0, 80.0))
        self.assertEqual(name_lvr("Momentum Home Loan 60LVR - Owner Occupier"), (None, 60.0))
        self.assertEqual(name_lvr("Home Loan up to 70% LVR"), (None, 70.0))
        self.assertEqual(name_lvr("Basic Home Loan"), (None, None))

    def test_above_prefixes_are_floors(self):
        self.assertEqual(name_lvr("CLASSIC HOME LOAN VARIABLE >90 LVR PI"), (90.01, None))
        self.assertEqual(name_lvr("Home Loan above 80% LVR"), (80.01, None))
        self.assertEqual(name_lvr("Home Loan over 80 LVR"), (80.01, None))
        self.assertEqual(name_lvr("Home Loan <=80 LVR"), (None, 80.0))


class ProductRowsTest(unittest.TestCase):
    def test_variable_row_converted_to_percent(self):
        (row,) = product_rows("Bank A", product())
        self.assertEqual(row["rate"], 6.19)
        self.assertEqual(row["comparisonRate"], 6.24)
        self.assertEqual((row["purpose"], row["repayment"], row["type"]), ("OO", "PI", "VARIABLE"))
        self.assertIsNone(row["fixedMonths"])

    def test_lvr_tier_fraction_and_percent_forms(self):
        tiers = [{"name": "LVR", "unitOfMeasure": "PERCENT", "minimumValue": "0.7001", "maximumValue": "0.8"}]
        (row,) = product_rows("Bank A", product(rates=[rate(tiers=tiers)]))
        self.assertEqual((row["lvrMin"], row["lvrMax"]), (70.01, 80.0))
        tiers = [{"name": "LVR", "unitOfMeasure": "PERCENT", "minimumValue": "60", "maximumValue": "80"}]
        (row,) = product_rows("Bank A", product(rates=[rate(tiers=tiers)]))
        self.assertEqual((row["lvrMin"], row["lvrMax"]), (60.0, 80.0))

    def test_lvr_tier_scale_decided_per_tier(self):
        # Woolworths Team Bank publishes "1"-"80": 1 is a percentage, not 100%.
        tiers = [{"unitOfMeasure": "PERCENT", "minimumValue": "1", "maximumValue": "80"}]
        (row,) = product_rows("Bank A", product(rates=[rate(tiers=tiers)]))
        self.assertEqual((row["lvrMin"], row["lvrMax"]), (1.0, 80.0))
        tiers = [{"unitOfMeasure": "PERCENT", "minimumValue": "0.8001", "maximumValue": None}]
        (row,) = product_rows("Bank A", product(rates=[rate(tiers=tiers)]))
        self.assertEqual((row["lvrMin"], row["lvrMax"]), (80.01, None))

    def test_lvr_from_name_only_when_no_tier(self):
        (row,) = product_rows("Bank A", product(name="Momentum 60-80LVR"))
        self.assertEqual((row["lvrMin"], row["lvrMax"]), (60.0, 80.0))
        tiers = [{"unitOfMeasure": "PERCENT", "minimumValue": "0", "maximumValue": "0.6"}]
        (row,) = product_rows("Bank A", product(name="Momentum 60-80LVR", rates=[rate(tiers=tiers)]))
        self.assertEqual((row["lvrMin"], row["lvrMax"]), (0.0, 60.0))

    def test_balance_tier(self):
        tiers = [{"unitOfMeasure": "DOLLAR", "minimumValue": "150000", "maximumValue": "99999999"}]
        (row,) = product_rows("Bank A", product(rates=[rate(tiers=tiers)]))
        self.assertEqual((row["balMin"], row["balMax"]), (150000.0, 99999999.0))

    def test_fixed_needs_term(self):
        rows = product_rows(
            "Bank A",
            product(
                name="Owner Occupied Home Loan",
                rates=[rate(lendingRateType="FIXED", additionalValue="P3Y"), rate(lendingRateType="FIXED")],
            ),
        )
        self.assertEqual([r["fixedMonths"] for r in rows], [36])

    def test_fixed_product_variable_row_is_revert_rate(self):
        rows = product_rows(
            "Bank A",
            product(name="3 Year Fixed Rate Home Loan", rates=[rate(), rate(lendingRateType="FIXED", additionalValue="P3Y")]),
        )
        self.assertEqual([r["type"] for r in rows], ["FIXED"])
        rows = product_rows(
            "Bank A",
            product(name="Fixed or Variable Home Loan", rates=[rate(), rate(lendingRateType="FIXED", additionalValue="P3Y")]),
        )
        self.assertEqual(sorted(r["type"] for r in rows), ["FIXED", "VARIABLE"])

    def test_skips_discounts_bad_rates_and_excluded_brands(self):
        rows = product_rows(
            "Bank A",
            product(rates=[rate(lendingRateType="DISCOUNT"), rate(rate="0"), rate(rate="0.9"), rate(rate="n/a")]),
        )
        self.assertEqual(rows, [])
        self.assertEqual(product_rows("BOQ Specialist", product()), [])

    def test_unknown_purpose_and_repayment_mean_any(self):
        (row,) = product_rows("Bank A", product(rates=[rate(loanPurpose="UNCONSTRAINED", repaymentType=None)]))
        self.assertEqual((row["purpose"], row["repayment"]), ("ANY", "ANY"))

    def test_name_fills_missing_purpose_and_repayment(self):
        (row,) = product_rows(
            "Bank A", product(name="Smart Home Loan Variable Interest Only", rates=[rate(loanPurpose=None, repaymentType=None)])
        )
        self.assertEqual((row["purpose"], row["repayment"]), ("ANY", "IO"))
        (row,) = product_rows("Bank A", product(name="Owner Occupied P&I", rates=[rate(loanPurpose=None, repaymentType=None)]))
        self.assertEqual((row["purpose"], row["repayment"]), ("OO", "PI"))

    def test_name_conflicting_with_fields_drops_row(self):
        rows = product_rows(
            "Bank A",
            product(name="LOW DEP VARIABLE OOC PI", rates=[rate(loanPurpose="INVESTMENT", repaymentType="INTEREST_ONLY")]),
        )
        self.assertEqual(rows, [])

    def test_name_naming_both_purposes_is_ignored(self):
        (row,) = product_rows("Bank A", product(name="Home Loan Owner Occupied & Investment", rates=[rate(loanPurpose="INVESTMENT")]))
        self.assertEqual(row["purpose"], "INV")

    def test_duplicate_rates_collapsed(self):
        rows = product_rows("Bank A", product(rates=[rate(), rate(additionalInfo="same rate again")]))
        self.assertEqual(len(rows), 1)


class BuildTest(unittest.TestCase):
    def test_build_summarises_brands(self):
        raw = [
            {"brand": "Zed Bank", "error": None, "products": [product()]},
            {"brand": "Alpha Bank", "error": "HTTP 403", "products": []},
        ]
        data = build(raw, "2026-12-15T00:00:00+00:00")
        self.assertEqual([b["name"] for b in data["brands"]], ["Alpha Bank", "Zed Bank"])
        self.assertEqual(data["brands"][0]["error"], "HTTP 403")
        self.assertEqual(len(data["rows"]), 1)
        self.assertEqual(data["fetchedAt"], "2026-12-15T00:00:00+00:00")


if __name__ == "__main__":
    unittest.main()
