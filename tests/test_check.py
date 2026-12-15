import unittest

from rates.check import problems


def data(n_rows, n_brands=10, rate=6.2):
    return {"rows": [{"brand": f"B{i % n_brands}", "rate": rate} for i in range(n_rows)]}


class CheckTest(unittest.TestCase):
    def test_healthy_refresh_passes(self):
        self.assertEqual(problems(data(6000, 70), data(6400, 72)), [])
        self.assertEqual(problems(data(6000, 70), None), [])

    def test_too_few_rows(self):
        self.assertTrue(any("minimum" in p for p in problems(data(500), None)))

    def test_drop_against_previous(self):
        found = problems(data(3000, 30), data(6400, 72))
        self.assertTrue(any("rows fell" in p for p in found))
        self.assertTrue(any("lenders fell" in p for p in found))

    def test_implausible_rates(self):
        self.assertTrue(any("outside" in p for p in problems(data(2000, rate=0.06), None)))


if __name__ == "__main__":
    unittest.main()
