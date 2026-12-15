import unittest
from unittest import mock

from rates import cdr


class SupportedVersionsTest(unittest.TestCase):
    def test_single_version(self):
        body = {"errors": [{"code": 406, "detail": "Value 3 is invalid for the x-v header. Versions available: 5"}]}
        self.assertEqual(cdr.supported_versions(body), ["5"])

    def test_list_and_range(self):
        body = {"errors": [{"detail": "Versions available: 3, 4"}]}
        self.assertEqual(cdr.supported_versions(body), ["4", "3"])
        body = {"errors": [{"detail": "Versions supported 2-5"}]}
        self.assertEqual(cdr.supported_versions(body), ["5", "4", "3", "2"])

    def test_no_hint(self):
        self.assertEqual(cdr.supported_versions({"errors": [{"detail": "Unsupported Version"}]}), [])


class GetJsonTest(unittest.TestCase):
    def test_negotiates_from_406_and_caches(self):
        replies = {
            "99": (406, {"errors": [{"detail": "Versions available: 7"}]}),
            "7": (200, {"data": {"ok": True}}),
        }
        calls = []

        def fake(url, version):
            calls.append(version)
            return replies[version]

        cache = {}
        with mock.patch.object(cdr, "_request", side_effect=fake):
            self.assertEqual(cdr.get_json("u", cache, "detail"), {"data": {"ok": True}})
            self.assertEqual(cache, {"detail": "7"})
            cdr.get_json("u", cache, "detail")
        self.assertEqual(calls, ["99", "7", "7"])

    def test_falls_back_when_406_names_no_version(self):
        def fake(url, version):
            return (200, {"v": version}) if version == "4" else (406, {"errors": [{"detail": "nope"}]})

        with mock.patch.object(cdr, "_request", side_effect=fake):
            self.assertEqual(cdr.get_json("u"), {"v": "4"})

    def test_other_errors_raise(self):
        with mock.patch.object(cdr, "_request", return_value=(403, {})):
            with self.assertRaises(cdr.CdrError):
                cdr.get_json("u")


class ListProductsTest(unittest.TestCase):
    def test_follows_pagination_and_filters_category(self):
        pages = [
            {
                "data": {"products": [{"productId": "a", "productCategory": "RESIDENTIAL_MORTGAGES"}]},
                "links": {"next": "page2"},
            },
            {
                "data": {
                    "products": [
                        {"productId": "b", "productCategory": "RESIDENTIAL_MORTGAGES"},
                        {"productId": "c", "productCategory": "PERS_LOANS"},
                    ]
                },
                "links": {},
            },
        ]
        with mock.patch.object(cdr, "get_json", side_effect=pages):
            got = cdr.list_mortgage_products(cdr.Brand("B", "https://x"), {})
        self.assertEqual([p["productId"] for p in got], ["a", "b"])


if __name__ == "__main__":
    unittest.main()
