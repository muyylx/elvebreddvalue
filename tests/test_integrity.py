import unittest
from decimal import Decimal
from scraper import shark_price_source, validate_update, CATEGORIES
from valuation import annotate_matching, trade_totals, verify_export


class IntegrityTests(unittest.TestCase):
    def test_zero_is_not_missing_or_fallback(self):
        self.assertEqual(shark_price_source({"x": 0, "rvalue": 2}, "x"),
                         (0, {"field": "x", "status": "source"}))
        self.assertEqual(shark_price_source({"x": None, "rvalue": 2}, "x"),
                         (2, {"field": "rvalue", "status": "fallback"}))
        self.assertEqual(shark_price_source({}, "x"), (None, {"field": None, "status": "missing"}))

    def test_source_precision_is_not_silently_changed(self):
        value = 0.8999999999999999
        self.assertEqual(shark_price_source({"x": value}, "x")[0], value)

    def test_decimal_trade_totals(self):
        shark, frost = trade_totals([0.1] * 18, 327)
        self.assertEqual(shark, Decimal("1.8"))
        self.assertAlmostEqual(float(frost), 1.8 / 327, places=16)
        self.assertEqual(trade_totals([327], 327), (Decimal(327), Decimal(1)))
        with self.assertRaises(ValueError):
            trade_totals([None], 327)
        self.assertEqual(trade_totals([0], 327), (Decimal(0), Decimal(0)))

    def test_matching_keeps_duplicates_and_hidden_records(self):
        rows = [
            {"id": 1, "name": "Rib Guitar", "hidden": False, "base_value": 0.25},
            {"id": 2, "name": "rib guitar", "hidden": False, "base_value": 0.5},
            {"id": 3, "name": "Rib Guitar", "hidden": True, "base_value": 1},
            {"id": 4, "name": "nan", "hidden": True, "base_value": None},
            {"id": 5, "name": "Apple", "hidden": False, "base_value": 0},
        ]
        annotate_matching({"toys": rows})
        self.assertEqual(rows[0]["match_candidate_ids"], [1, 2])
        self.assertTrue(rows[1]["match_ambiguous"])
        self.assertFalse(rows[2]["matchable"])
        self.assertFalse(rows[3]["price_available"])
        self.assertTrue(rows[4]["price_available"])
        self.assertEqual(len(rows), 5)

    def test_raw_export_check_detects_changed_price(self):
        source = {"pets": [{"id": 1, "rvalue": 0}]}
        snapshot = {"currency": {"frost_in_shark": 327},
                    "counts": {"food": 1, "total": 1},
                    "food": [{"id": 1, "base_value": 0, "frost_value": 0,
                              "price_sources": {"base": {"field": "rvalue", "status": "fallback"}}}]}
        verify_export(source, snapshot, ["food"], [])
        snapshot["food"][0]["base_value"] = 1
        with self.assertRaises(ValueError):
            verify_export(source, snapshot, ["food"], [])

    def test_only_reviewed_missing_id_is_allowed(self):
        previous = {key: [] for key in CATEGORIES.values()}
        current = {key: [] for key in CATEGORIES.values()}
        previous["source"] = current["source"] = {"version": 1}
        previous["food"] = [{"id": 1, "name": "Apple", "base_value": 0}]
        with self.assertRaises(ValueError):
            validate_update(previous, current)
        validate_update(previous, current, ["food:1"])
