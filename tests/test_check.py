import unittest

from rates.check import KEY_LENDERS, problems


def data(n_rows, n_brands=60, rate=6.2):
    brands = KEY_LENDERS + [f"B{i}" for i in range(max(0, n_brands - len(KEY_LENDERS)))]
    return {"rows": [{"brand": brands[i % len(brands)], "rate": rate} for i in range(n_rows)]}


class CheckTest(unittest.TestCase):
    def test_healthy_refresh_passes(self):
        self.assertEqual(problems(data(6000, 70), data(6400, 72)), [])
        self.assertEqual(problems(data(6000, 70), None), [])

    def test_too_few_rows(self):
        self.assertTrue(any("minimum 1000" in p for p in problems(data(500), None)))

    def test_drop_against_previous(self):
        found = problems(data(3000, 50), data(6400, 72))
        self.assertTrue(any("rows fell" in p for p in found))
        self.assertTrue(any("lenders fell" in p for p in found))

    def test_absolute_lender_floor(self):
        self.assertTrue(any("lenders (minimum" in p for p in problems(data(3000, 40), None)))

    def test_missing_key_lender(self):
        d = data(6000, 70)
        d["rows"] = [r for r in d["rows"] if r["brand"] != "CommBank"]
        self.assertTrue(any("CommBank" in p for p in problems(d, data(6000, 70))))

    def test_implausible_or_missing_rates(self):
        self.assertTrue(any("outside" in p for p in problems(data(2000, rate=0.06), None)))
        d = data(2000)
        d["rows"][0]["rate"] = None
        self.assertTrue(any("outside" in p for p in problems(d, None)))


if __name__ == "__main__":
    unittest.main()
