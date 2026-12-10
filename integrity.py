"""Strict JSON, Worker schema compatibility and anomaly confirmation."""
import json
import math
from datetime import datetime

def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result

def reject_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")

def strict_loads(data):
    return json.loads(data, object_pairs_hook=unique_pairs, parse_constant=reject_constant)

def strict_decoder():
    return json.JSONDecoder(object_pairs_hook=unique_pairs, parse_constant=reject_constant)

def price(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0

def require(ok, message):
    if not ok:
        raise ValueError(message)

def validate_snapshot(data, categories, forms):
    require(isinstance(data, dict), "Invalid snapshot root")
    counts = data["counts"]
    require(set(counts) == set(categories) | {"total"}, "Category count keys")
    require(all(type(n) is int and n > 0 for n in counts.values()), "Invalid counts")
    require(counts["total"] == sum(counts[k] for k in categories), "Total mismatch")
    for key in ("updated_at", "checked_at", "data_updated_at"):
        require(datetime.fromisoformat(data[key]).tzinfo is not None, f"Invalid {key}")
    currency = data["currency"]
    rates = currency["units_per_shark"]
    rate = currency["frost_in_shark"]
    require(currency["base"] == "Shark" and rates["Shark"] == 1, "Invalid base currency")
    require(price(rate) and rate >= 1 and price(rates["Frost"]) and rates["Frost"] == 1 / rate, "Invalid Frost rate")
    seen = set()
    reference = None
    for cat in categories:
        rows = data[cat]
        require(isinstance(rows, list) and len(rows) == counts[cat], f"Invalid {cat} count")
        for x in rows:
            require(type(x["id"]) is int and x["id"] >= 0 and x["id"] not in seen, "Invalid or duplicate ID")
            seen.add(x["id"])
            require(isinstance(x["name"], str) and x["name"].strip(), "Invalid name")
            require(x["price_unit"] == "Shark" and type(x["hidden"]) is bool, "Invalid price unit or visibility")
            require(x.get("rarity") is None or isinstance(x["rarity"], str), "Invalid rarity")
            require(x.get("status") is None or isinstance(x["status"], str), "Invalid status")
            base, frost = x["base_value"], x["frost_value"]
            require((base is None and frost is None and cat != "pets") or
                    (price(base) and price(frost) and frost == base / rate), "Invalid base/Frost pair")
            if cat == "pets":
                require(set(x["forms"]) == set(forms) == set(x["frost_forms"]), "Invalid forms")
                require(x["forms"]["Normal"] == base and x["frost_forms"]["Normal"] == frost, "Normal mismatch")
                for form in forms:
                    v, converted = x["forms"][form], x["frost_forms"][form]
                    require(price(v) and price(converted) and converted == v / rate, "Invalid or missing pet form")
                if x["id"] == currency["frost_reference_id"]:
                    reference = x
    require(reference is not None and reference["name"] == "Frost Dragon" and not reference["hidden"], "Invalid Frost reference")
    require(reference["forms"]["FR"] == rate, "Frost rate does not equal exported FR price")
    return True

def price_map(data, categories):
    out = {}
    for cat in categories:
        for x in data.get(cat, []):
            for form, v in x.get("forms", {"base": x["base_value"]}).items():
                out[(cat, x["id"], form)] = v
    return out

def anomalies(old, new, categories):
    a, b = price_map(old, categories), price_map(new, categories)
    return {k: v for k, v in b.items() if k in a and price(a[k]) and price(v)
            and a[k] != v and (min(a[k], v) == 0 or max(a[k], v) >= 5 * min(a[k], v))}
