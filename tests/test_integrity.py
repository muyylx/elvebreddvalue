import unittest
from decimal import Decimal
from scraper import shark_price_source, validate_update, CATEGORIES, missing_items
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

    def test_missing_no_potion_form_uses_its_own_tier_first(self):
        row = {"rvalue": 1, "nvalue": 4, "mvalue": 12, "value": 20}
        self.assertEqual(shark_price_source(row, "nvalue - nopotion"),
                         (4, {"field": "nvalue", "status": "fallback"}))
        self.assertEqual(shark_price_source(row, "mvalue - nopotion"),
                         (12, {"field": "mvalue", "status": "fallback"}))
        self.assertEqual(shark_price_source(row, "nvalue - fly"),
                         (1, {"field": "rvalue", "status": "fallback"}))

    def test_category_move_keeps_id_without_allow_removal(self):
        item = {"id": 1, "name": "Toy", "base_value": 2}
        before = {cat: [] for cat in CATEGORIES.values()}
        after = {cat: [] for cat in CATEGORIES.values()}
        before.update(toys=[item], source={"version": 1})
        after.update(accessories=[item], source={"version": 2})
        self.assertEqual(missing_items(before, after), set())
        validate_update(before, after)

    def test_missing_item_cannot_publish_without_confirmation(self):
        item = {"id": 1, "name": "Toy", "base_value": 2}
        before = {cat: [] for cat in CATEGORIES.values()}
        after = {cat: [] for cat in CATEGORIES.values()}
        before.update(toys=[item], source={"version": 1})
        after.update(source={"version": 2})
        self.assertEqual(missing_items(before, after), {"toys:1"})
        with self.assertRaisesRegex(ValueError, "Published ID 1 disappeared"):
            validate_update(before, after)
        validate_update(before, after, {"toys:1"})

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
        self.assertFalse(rows[0]["auto_name_matchable"])
        self.assertFalse(rows[1]["auto_name_matchable"])
        self.assertFalse(rows[2]["auto_name_matchable"])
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

class PublicationGuardTests(unittest.TestCase):
    def test_strict_json(self):
        from integrity import strict_loads
        for raw in ('{"x":1,"x":1}', '{"x":{"y":1,"y":2}}', '{"x":Infinity}'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                strict_loads(raw)

    def test_anomaly_detection(self):
        from integrity import anomalies
        old = {"food": [{"id": 1, "base_value": 1}]}
        for value, expected in ((5, True), (2, False), (0, True), (None, False)):
            new = {"food": [{"id": 1, "base_value": value}]}
            self.assertEqual(bool(anomalies(old, new, ["food"])), expected)

    def test_frost_reference_and_schema(self):
        from copy import deepcopy
        from integrity import validate_snapshot
        now = "2026-01-01T00:00:00+00:00"
        forms = {"Normal": 300, "FR": 327}
        row = {"id": 170, "name": "Frost Dragon", "hidden": False, "price_unit": "Shark",
               "base_value": 300, "frost_value": 300/327,
               "forms": forms, "frost_forms": {key: value/327 for key, value in forms.items()}}
        snapshot = {"updated_at": now, "checked_at": now, "data_updated_at": now,
                    "counts": {"pets": 1, "total": 1}, "pets": [row],
                    "currency": {"base": "Shark", "units_per_shark": {"Shark": 1, "Frost": 1/327},
                                 "frost_in_shark": 327, "frost_reference_id": 170}}
        self.assertTrue(validate_snapshot(snapshot, ["pets"], ["Normal", "FR"]))
        for field, value in (("base_value", 1), ("price_unit", "Frost"), ("forms", {"Normal": 300})):
            invalid = deepcopy(snapshot)
            invalid["pets"][0][field] = value
            with self.assertRaises(ValueError):
                validate_snapshot(invalid, ["pets"], ["Normal", "FR"])

class ExtendedIntegrityTests(unittest.TestCase):
    def test_punctuation_candidates_and_availability(self):
        rows = [
            {"id": 1, "name": "Ride-A-Pet", "hidden": False, "base_value": None},
            {"id": 2, "name": "Ride a Pet", "hidden": False, "base_value": 2},
        ]
        annotate_matching({"food": rows})
        self.assertTrue(rows[0]["identifiable"])
        self.assertFalse(rows[0]["valuable"])
        self.assertTrue(rows[0]["loose_match_ambiguous"])
        self.assertFalse(rows[0]["auto_name_matchable"])
        self.assertFalse(rows[1]["auto_name_matchable"])
        self.assertEqual(rows[0]["loose_match_candidate_ids"], [1, 2])
        self.assertFalse(rows[0]["match_ambiguous"])

    def test_decimal_frost(self):
        from valuation import frost_decimal
        self.assertIsNone(frost_decimal(None, 327))
        self.assertEqual(Decimal(frost_decimal(327, 327)), Decimal(1))
        self.assertEqual(Decimal(frost_decimal(0.9, 3)), Decimal("0.3"))

    def test_mass_shift(self):
        from integrity import anomalies
        old = {"food": [{"id": i, "base_value": 1} for i in range(30)]}
        new = {"food": [{"id": i, "base_value": 1.2} for i in range(30)]}
        self.assertEqual(len(anomalies(old, new, ["food"])), 30)

    def test_same_key_conflict(self):
        from integrity import snapshot_conflict, catalogue_fingerprint
        src = {"version": 1, "key": "x", "catalogue_sha256": "old"}
        old = {"source": src, "food": [{"id": 1, "base_value": 1}]}
        new = {"source": {**src, "catalogue_sha256": "new"}, "food": [{"id": 1, "base_value": 2}]}
        self.assertTrue(snapshot_conflict(old, new, ["food"]))
        self.assertFalse(snapshot_conflict(old, old, ["food"]))
        self.assertFalse(snapshot_conflict(old, {**new, "source": {**src, "key": "y"}}, ["food"]))
        self.assertEqual(catalogue_fingerprint({"pets": [{"id": 2}, {"id": 1}]}),
                         catalogue_fingerprint({"pets": [{"id": 1}, {"id": 2}]}))

    def test_time_consistency(self):
        from integrity import validate_times
        stamp = "2026-01-02T00:00:00+00:00"
        data = {"updated_at": stamp, "checked_at": stamp, "data_updated_at": stamp}
        self.assertTrue(validate_times(data))
        with self.assertRaises(ValueError):
            validate_times(data, {"updated_at": "2026-01-03T00:00:00+00:00"})
        with self.assertRaises(ValueError):
            validate_times({key: "2099-01-01T00:00:00+00:00" for key in data})

class LiteralAndCategoryTests(unittest.TestCase):
    def test_source_lexeme_and_decimal_verification(self):
        from integrity import strict_loads, validate_decimal_conversion
        from valuation import frost_decimal
        row = strict_loads('{"x":0.1234567890123456789}', preserve_literals=True)
        value, meta = shark_price_source(row, "x")
        self.assertEqual(meta["source_decimal"], "0.1234567890123456789")
        self.assertEqual(frost_decimal(value, 1), "0.1234567890123456789")
        validate_decimal_conversion(value, "0.1234567890123456789", 1, meta)
        with self.assertRaises(ValueError):
            validate_decimal_conversion(value, "0.12", 1, meta)

    def test_technical_placeholder_is_not_trade_item(self):
        rows = [{"id": 2660, "name": "Add", "hidden": False, "base_value": 0}]
        annotate_matching({"other": rows})
        self.assertFalse(rows[0]["identifiable"])
        self.assertTrue(rows[0]["technical_placeholder"])

    def test_category_cluster(self):
        from integrity import anomalies
        old = {"food": [{"id": i, "base_value": 1} for i in range(10)],
               "pets": [{"id": i+100, "base_value": 1} for i in range(100)]}
        new = {**old, "food": [{"id": i, "base_value": 1.2 if i < 3 else 1} for i in range(10)]}
        self.assertEqual(len(anomalies(old, new, ["food", "pets"])), 3)

    def test_120_seconds_clock_skew(self):
        from datetime import datetime, timezone, timedelta
        from integrity import validate_times
        now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        stamp = (now + timedelta(seconds=121)).isoformat()
        with self.assertRaises(ValueError):
            validate_times({key: stamp for key in ("updated_at", "checked_at", "data_updated_at")}, now=now)
