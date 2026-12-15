import unittest

from rates.build import build
from rates.normalize import (
    cashback_direct_only,
    cashback_purpose,
    cashback_repayable,
    cashback_settle,
    cashback_tiers,
    cashback_until,
    duration_months,
    excluded_product,
    fee_key,
    has_offset,
    name_lvr,
    product_cashback,
    product_fees,
    product_rows,
)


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


def fee(name, fee_type, amount=None, **extra):
    out = {"name": name, "feeType": fee_type, **extra}
    if amount is not None:
        out["fixedAmount"] = {"amount": amount}
    return out


class ProductFeesTest(unittest.TestCase):
    def fees(self, *fees):
        return product_fees(product(fees=list(fees)))

    def test_counts_setup_fees_and_skips_conditional_ones(self):
        got = self.fees(
            fee("Establishment Fee", "UPFRONT", "600.00"),
            fee("Settlement Fee", "EVENT", "150.00"),  # some banks file set-up fees as EVENT
            fee("Late Payment Fee", "EVENT", "20.00"),
            fee("Construction progress payment fee", "UPFRONT", "75.00"),
            fee("Valuation Fee", "UPFRONT", "300.00"),
            fee("Mortgage registration fee", "UPFRONT", "238.00"),  # government: a switching cost
            fee("Mortgage Discharge Fee", "EXIT", "350.00"),
        )
        self.assertEqual(got["upfront"], 750)
        self.assertEqual(got["annual"], 0)
        self.assertEqual(got["items"], [["Establishment Fee", 600.0, "upfront"], ["Settlement Fee", 150.0, "upfront"]])
        self.assertNotIn("more", got)

    def test_alternatives_of_one_kind_count_once(self):
        got = self.fees(
            fee("application_fee", "UPFRONT", "300"),
            fee("Loan Establishment Fee", "UPFRONT", "855"),
            fee("Legal Review Fee", "UPFRONT", "350"),
            fee("Document preparation fee", "UPFRONT", "100"),
        )
        self.assertEqual(got["upfront"], 855 + 350)
        self.assertEqual([i[0] for i in got["items"]], ["Loan Establishment Fee", "Legal Review Fee"])

    def test_ongoing_fee_is_annualised(self):
        monthly = self.fees(fee("Monthly Service Fee", "PERIODIC", "10.00", additionalValue="P1M"))
        self.assertEqual(monthly["annual"], 120)
        self.assertEqual(monthly["items"], [["Monthly Service Fee", 120.0, "yearly"]])
        self.assertEqual(self.fees(fee("Annual Package Fee", "PERIODIC", "395", additionalValue="P1Y"))["annual"], 395)
        # Period in words, missing, or only in the name.
        self.assertEqual(self.fees(fee("Loan account fee", "PERIODIC", "8", additionalValue="Monthly"))["annual"], 96)
        self.assertEqual(self.fees(fee("monthly_admin_fee", "PERIODIC", "5"))["annual"], 60)
        self.assertEqual(self.fees(fee("Home Loan Package Fee", "PERIODIC", "395", additionalValue="0"))["annual"], 395)
        # No way to tell how often: left out rather than guessed.
        self.assertEqual(self.fees(fee("Loan account fee", "PERIODIC", "8"))["annual"], 0)

    def test_package_fee_filed_as_upfront_is_yearly(self):
        got = self.fees(fee("Annual Package Fee", "UPFRONT", "395"), fee("Establishment fee", "UPFRONT", "0"))
        self.assertEqual((got["upfront"], got["annual"]), (0, 395))

    def test_dearest_ongoing_fee_only(self):
        got = self.fees(
            fee("Annual Package Fee", "PERIODIC", "395", additionalValue="P1Y"),
            fee("Monthly account keeping fee", "PERIODIC", "8", additionalValue="P1M"),
            fee("Monthly offset account fee", "PERIODIC", "10", additionalValue="P1M"),  # optional feature
            fee("Arrears fee", "PERIODIC", "15", additionalValue="P1M"),
        )
        self.assertEqual(got["annual"], 395)

    def test_old_api_amount_field_and_unpriced_fees(self):
        got = self.fees(
            {"name": "Application fee", "feeType": "UPFRONT", "amount": "250.00"},
            {"name": "Settlement fee", "feeType": "UPFRONT", "feeMethodUType": "variable"},
        )
        self.assertEqual(got["upfront"], 250)
        self.assertTrue(got["more"])

    def test_no_fee_list_is_unknown_not_zero(self):
        self.assertIsNone(product_fees(product()))
        self.assertEqual(self.fees(), {"upfront": 0, "annual": 0, "items": []})


class OffsetTest(unittest.TestCase):
    def test_feature_or_name_says_offset(self):
        self.assertTrue(has_offset(product(features=[{"featureType": "REDRAW"}, {"featureType": "OFFSET"}])))
        self.assertTrue(has_offset(product(name="Variable Rate Offset Home Loan")))
        self.assertFalse(has_offset(product(features=[{"featureType": "REDRAW"}])))
        self.assertFalse(has_offset(product()))

    def test_name_ruling_it_out_wins(self):
        no_offset = product(name="Owner Occupier P&I No Offset Mortgage", features=[{"featureType": "OFFSET"}])
        self.assertFalse(has_offset(no_offset))
        self.assertFalse(has_offset(product(name="Home Loan (Non-Offset)")))
        self.assertFalse(has_offset(product(name="Basic Loan without offset")))


def cashback(value, info=""):
    return {"featureType": "CASHBACK_OFFER", "additionalValue": value, "additionalInfo": info}


class CashbackTest(unittest.TestCase):
    def offers(self, *features):
        return product_cashback(product(features=list(features)))

    def test_tiers_become_a_range(self):
        got = self.offers(
            {"featureType": "REDRAW"},
            cashback("2000.00", "$2,000 cashback for eligible loans from $400,000 to $699,999."),
            cashback("3000.0000000000", "$3,000 cashback for eligible loans of\n $700,000 or more."),
        )
        self.assertEqual((got["min"], got["max"]), (2000, 3000))
        self.assertEqual(got["info"][1], "$3,000 cashback for eligible loans of $700,000 or more.")

    def test_range_in_one_value(self):
        self.assertEqual(self.offers(cashback("2,500-3,000", "Online offer"))["min"], 2500)
        self.assertEqual(self.offers(cashback("2500.00 - 3000.00"))["max"], 3000)

    def test_first_home_offers_and_junk_are_left_out(self):
        self.assertIsNone(self.offers(cashback("3000", "If you're buying your first home, you could get $3,000")))
        self.assertIsNone(self.offers(cashback("See terms")))
        self.assertIsNone(self.offers(cashback("0.5", "0.5% of the loan")))
        self.assertIsNone(self.offers({"featureType": "OFFSET"}))
        got = self.offers(cashback("2500", "First Home Buyer offer"), cashback("2000", "Switching to us"))
        self.assertEqual((got["min"], got["max"], got["info"]), (2000, 2000, ["Switching to us"]))


class CashbackChannelTest(unittest.TestCase):
    def test_conditions_that_leave_out_a_broker_lodged_loan(self):
        for text in (
            "Available for eligible external refinance and investor home loans applied for directly with Great Southern Bank.",
            "Online cashback offer available on eligible loans for applications submitted through our online application channel.",
            "Online Cashback Offer available on eligible purchased and refinanced loans",
            "Apply online or in branch by 30 June.",
            "Not available for loans introduced by a mortgage broker.",
            "Excludes applications lodged through brokers.",
            "Loans submitted via a broker are not eligible.",
        ):
            self.assertTrue(cashback_direct_only(text), text)
        for text in (
            "$2,000 cashback for new purchase or refinance home loans. Loans from $250,000 to $499,999. Max LVR 80%.",
            "Switching to Greater Bank could score you up to $2,500 cashback. Applicable for eligible owner occupied loans.",
            "for customers who refinance from another financial institution and settle within 120 days of the application date.",
            "Available through your broker or directly. Paid into a direct debit account.",
            "",
        ):
            self.assertFalse(cashback_direct_only(text), text)

    def test_open_is_the_range_a_broker_lodged_loan_might_get(self):
        offers = lambda *features: product_cashback(product(features=list(features)))
        mixed = offers(
            cashback("2000", "Switching to us could score you $2,000."),
            cashback("3000", "Online cashback offer for applications submitted through our online application channel."),
        )
        self.assertEqual((mixed["min"], mixed["max"]), (2000, 3000))
        self.assertEqual(mixed["open"], {"min": 2000, "max": 2000})
        direct = offers(cashback("2000", "For loans applied for directly with the bank."), cashback("3000", "Applied for directly."))
        self.assertEqual((direct["min"], direct["max"], direct["open"]), (2000, 3000, None))
        self.assertEqual(offers(cashback("2500"))["open"], {"min": 2500, "max": 2500})  # says nothing: open


class CashbackTiersTest(unittest.TestCase):
    def test_one_tier_per_feature(self):
        self.assertEqual(
            cashback_tiers("$2,000 cashback for eligible loans from $400,000 to $699,999. Available for refinance.", [2000.0]),
            [{"amount": 2000, "minLoan": 400000, "maxLoan": 699999}],
        )
        self.assertEqual(
            cashback_tiers("$3,000 cashback for eligible loans of $700,000 or more. Terms apply.", [3000.0]),
            [{"amount": 3000, "minLoan": 700000}],
        )
        self.assertEqual(
            cashback_tiers("$4,000 cashback for new purchase or refinance home loans. Min loan size $750,000. Max LVR 80%.", [4000.0]),
            [{"amount": 4000, "minLoan": 750000, "maxLvr": 80}],
        )

    def test_several_tiers_in_one_feature(self):
        text = (
            "Switching to Greater Bank could score you up to $2,500 cashback. Applicable for eligible owner occupied and "
            "investment home loans. $2,000 cashback for loans ≥$250,000 with LVR of less than or equal to 80%, or $2,500 "
            "cashback for loans ≥$500,000 with LVR of less than or equal to 80%. Only one (1) Cashback Payment per eligible loan."
        )
        self.assertEqual(
            cashback_tiers(text, [2500.0]),
            [{"amount": 2000, "minLoan": 250000, "maxLvr": 80}, {"amount": 2500, "minLoan": 500000, "maxLvr": 80}],
        )

    def test_no_amount_in_the_wording_is_one_tier_at_the_low_end(self):
        self.assertEqual(cashback_tiers("Online cashback offer available on eligible loans.", [2500.0, 3000.0]), [{"amount": 2500}])
        self.assertEqual(
            cashback_tiers("A cashback payment of $2,500 for applications greater than $250,000 with a Loan to Value Ratio (LVR) of equal to or less than 95%.", [2500.0]),
            [{"amount": 2500, "minLoan": 250000, "maxLvr": 95}],
        )
        self.assertEqual(cashback_tiers("Loans up to $1,000,000 only.", [1500.0]), [{"amount": 1500, "maxLoan": 1000000}])
        self.assertEqual(cashback_tiers("", [2000.0]), [{"amount": 2000}])

    def test_purpose(self):
        self.assertEqual(cashback_purpose("The $2000 BOQ Classic Refinance Cashback offer is being extended"), "refinance")
        self.assertEqual(cashback_purpose("for customers who refinance from another financial institution"), "refinance")
        self.assertEqual(cashback_purpose("Switching to Greater Bank could score you up to $2,500 cashback."), "refinance")
        self.assertEqual(cashback_purpose("$1,500 cashback when you purchase a home with us."), "purchase")
        self.assertEqual(cashback_purpose("Available to home buyers only."), "purchase")
        self.assertIsNone(cashback_purpose("$2,000 cashback for new purchase or refinance home loans."))
        self.assertIsNone(cashback_purpose("Online cashback offer available on eligible loans."))

    def test_product_tiers_span_features_and_drop_purchase_only_offers(self):
        offers = lambda *features: product_cashback(product(features=list(features)))
        got = offers(
            cashback("2000.00", "$2,000 cashback for eligible loans from $400,000 to $699,999. Applied for directly with us."),
            cashback("3000.00", "$3,000 cashback for eligible loans of $700,000 or more. Applied for directly with us."),
            cashback("1500", "$1,500 cashback when you purchase a home."),
        )
        self.assertEqual((got["min"], got["max"], got["open"]), (2000, 3000, None))
        self.assertEqual(
            got["tiers"],
            [
                {"amount": 2000, "minLoan": 400000, "maxLoan": 699999, "direct": True},
                {"amount": 3000, "minLoan": 700000, "direct": True},
            ],
        )
        self.assertIsNone(offers(cashback("1500", "$1,500 cashback when you purchase a home.")))
        # Tiers written inside one feature widen the range past the published value.
        inside = offers(cashback("2500.00", "$2,000 cashback for loans ≥$250,000, or $2,500 cashback for loans ≥$500,000."))
        self.assertEqual((inside["min"], inside["max"]), (2000, 2500))
        # The same loans published with two amounts: the lower one counts.
        typo = offers(
            cashback("2000", "$2,000 cashback. Loans from $250,000 to $499,999. Max LVR 80%."),
            cashback("3000", "$3,000 cashback. Loans from $250,000 to $499,999. Max LVR 80%."),
            cashback("4000", "$4,000 cashback. Min loan size $750,000. Max LVR 80%."),
        )
        self.assertEqual(
            typo["tiers"],
            [
                {"amount": 2000, "minLoan": 250000, "maxLoan": 499999, "maxLvr": 80},
                {"amount": 4000, "minLoan": 750000, "maxLvr": 80},
            ],
        )


class CashbackClosingTest(unittest.TestCase):
    BOQ = (
        "The $2000 BOQ Classic Refinance Cashback offer is being extended for applications submitted on or after Friday, "
        "28 August 2026 until the new application deadline of Sunday, 28 February 2027, and must settle within 120 days."
    )

    def test_closing_date(self):
        self.assertEqual(cashback_until(self.BOQ), "2027-02-28")
        self.assertEqual(cashback_until("Offer ends 30 June 2027. Settle by 30th Sep 2027."), "2027-06-30")
        self.assertIsNone(cashback_until("Loans must settle before 30 April 2027."))  # not an application date
        self.assertEqual(cashback_until("Apply before 1 March, 2027"), "2027-03-01")
        self.assertIsNone(cashback_until("Available from 1 July 2026 for eligible loans."))  # a start, not an end
        self.assertIsNone(cashback_until("Offered by the bank since 1 July 2026."))
        self.assertIsNone(cashback_until("Must settle within 120 days of the application date."))
        self.assertIsNone(cashback_until(""))

    def test_closed_offers_are_left_out_and_open_ones_carry_the_date(self):
        boq, plain = cashback("2000", self.BOQ), cashback("1500", "$1,500 cashback for loans of $300,000 or more.")
        live = product_cashback(product(features=[boq, plain]), "2026-12-15")
        self.assertEqual(
            live["tiers"], [{"amount": 1500, "minLoan": 300000}, {"amount": 2000, "until": "2027-02-28", "settle": {"days": 120}}]
        )
        self.assertEqual(product_cashback(product(features=[boq]), "2027-02-28")["max"], 2000)  # the last day counts
        closed = product_cashback(product(features=[boq, plain]), "2027-03-01")
        self.assertEqual((closed["min"], closed["max"], closed["tiers"]), (1500, 1500, [{"amount": 1500, "minLoan": 300000}]))
        self.assertIsNone(product_cashback(product(features=[boq]), "2027-03-01"))
        self.assertEqual(product_cashback(product(features=[boq]))["max"], 2000)  # no date given: nothing is dropped

    def test_build_drops_offers_closed_before_the_fetch(self):
        raw = [{"brand": "Zed Bank", "error": None, "products": [product(features=[cashback("2000", self.BOQ)])]}]
        self.assertIn("Zed Bank|p1", build(raw, "2027-02-28T03:00:00+00:00")["cashback"])
        self.assertEqual(build(raw, "2027-03-02T03:00:00+00:00")["cashback"], {})


class CashbackRepayableTest(unittest.TestCase):
    IMB = (
        "$2,000 cashback for new purchase or refinance home loans. Loans from $250,000 to $499,999. Max LVR 80%. "
        "Entitlement to cashback is conditional on the loan being active for at least 12 months. 50% of the cashback is "
        "repayable if the loan is discharged within 12 months of the settlement date. Excludes: refinance of IMB loans."
    )

    def test_what_goes_back_and_when(self):
        self.assertEqual(cashback_repayable(self.IMB), {"months": 12, "share": 0.5})
        self.assertEqual(cashback_repayable("The cashback must be repaid if the loan is closed within 2 years."), {"months": 24})
        self.assertEqual(cashback_repayable("We may claw back the payment if you refinance within the first 18 months."), {"months": 18})
        self.assertEqual(cashback_repayable("Conditional on the loan being active for at least 12 months."), {"months": 12})
        self.assertEqual(cashback_repayable("The loan must remain open for a minimum of 24 months."), {"months": 24})
        self.assertIsNone(cashback_repayable("Must settle within 120 days of the loan application date."))
        self.assertIsNone(cashback_repayable("Paid within 2 months of settlement."))
        self.assertIsNone(cashback_repayable(""))

    def test_tiers_carry_it(self):
        got = product_cashback(product(features=[cashback("2000", self.IMB), cashback("1500", "$1,500 cashback for loans of $100,000 or more.")]))
        self.assertEqual(
            got["tiers"],
            [
                {"amount": 1500, "minLoan": 100000},
                {"amount": 2000, "minLoan": 250000, "maxLoan": 499999, "maxLvr": 80, "repay": {"months": 12, "share": 0.5}},
            ],
        )


class CashbackSettleTest(unittest.TestCase):
    BOQ = (
        "The $2000 BOQ Classic Refinance Cashback offer is being extended for applications submitted on or after Friday, "
        "28 August 2026 until the new application deadline of Sunday, 28 February 2027, and must settle within 120 days "
        "of the loan application date."
    )

    def test_how_soon_the_loan_must_settle(self):
        self.assertEqual(cashback_settle(self.BOQ), {"days": 120})
        self.assertEqual(cashback_settle("Drawdown within 180 days of applying, bonus paid after settlement."), {"days": 180})
        self.assertEqual(cashback_settle("Loan must be funded within 3 months of approval."), {"days": 90})
        self.assertEqual(cashback_settle("Apply by 28 February 2027 and settle by 30 April 2027."), {"by": "2027-04-30"})
        self.assertEqual(
            cashback_settle("Settle within 90 days. Settlement must occur on or before 31st May 2027."), {"days": 90, "by": "2027-05-31"}
        )
        # When the cashback is paid, or how long the loan must stay, is not when it must settle.
        self.assertIsNone(cashback_settle("After settlement, the cashback is paid within 60 days."))
        self.assertIsNone(cashback_settle("Cashback will be paid within 60 days of settlement."))
        self.assertIsNone(cashback_settle("50% of the cashback is repayable if the loan is discharged within 12 months of the settlement date."))
        self.assertIsNone(cashback_settle(""))

    def test_tiers_carry_it_and_a_passed_date_drops_the_offer(self):
        got = product_cashback(product(features=[cashback("2000", self.BOQ)]), on="2026-12-15")
        self.assertEqual(got["tiers"], [{"amount": 2000, "until": "2027-02-28", "settle": {"days": 120}}])
        dated = product(features=[cashback("2000", "$2,000 cashback. Apply by 28 February 2027 and settle by 30 April 2027.")])
        self.assertEqual(
            product_cashback(dated, on="2027-02-01")["tiers"], [{"amount": 2000, "until": "2027-02-28", "settle": {"by": "2027-04-30"}}]
        )
        self.assertIsNone(product_cashback(dated, on="2027-03-15"))  # applications have closed
        late = product(features=[cashback("2000", "$2,000 cashback. Loans must settle by 30 April 2027.")])
        self.assertEqual(product_cashback(late, on="2027-04-30")["tiers"], [{"amount": 2000, "settle": {"by": "2027-04-30"}}])
        self.assertIsNone(product_cashback(late, on="2027-05-01"))


class BuildTest(unittest.TestCase):
    def test_build_keeps_cashback_for_products_with_rates(self):
        raw = [{"brand": "Zed Bank", "error": None, "products": [product(features=[cashback("2000", "Refinance offer")])]}]
        data = build(raw, "2026-12-15T00:00:00+00:00")
        self.assertEqual(
            data["cashback"],
            {
                "Zed Bank|p1": {
                    "min": 2000.0,
                    "max": 2000.0,
                    "info": ["Refinance offer"],
                    "open": {"min": 2000.0, "max": 2000.0},
                    "tiers": [{"amount": 2000.0}],
                }
            },
        )

    def test_build_lists_products_with_offset(self):
        raw = [
            {
                "brand": "Zed Bank",
                "error": None,
                "products": [
                    product(features=[{"featureType": "OFFSET"}]),
                    {**product(name="Basic"), "productId": "p2"},
                    {**product(name="Bridging Offset Loan"), "productId": "p3"},  # no rate rows
                ],
            }
        ]
        self.assertEqual(build(raw, "2026-12-15T00:00:00+00:00")["offset"], ["Zed Bank|p1"])

    def test_build_keeps_fees_for_products_with_rates(self):
        raw = [
            {
                "brand": "Zed Bank",
                "error": None,
                "products": [
                    product(fees=[fee("Establishment Fee", "UPFRONT", "600")]),
                    {**product(name="Bridging Loan", fees=[fee("Establishment Fee", "UPFRONT", "900")]), "productId": "p2"},
                    {**product(name="No fee list"), "productId": "p3"},
                ],
            }
        ]
        data = build(raw, "2026-12-15T00:00:00+00:00")
        self.assertEqual(list(data["fees"]), [fee_key("Zed Bank", "p1")])
        self.assertEqual(data["fees"]["Zed Bank|p1"]["upfront"], 600)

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
