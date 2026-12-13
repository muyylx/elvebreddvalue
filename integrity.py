"""Strict JSON, Worker schema compatibility and anomaly confirmation."""
import json
import math
from datetime import datetime, timezone, timedelta
from hashlib import sha256
from decimal import Decimal

OTHER_CURRENCY_FIELDS = {
    "frost_value", "frost_forms", "frost_value_decimal", "frost_forms_decimal",
    "ride_potion_value", "ride_potion_forms",
}

def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result

def reject_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")

class SourceFloat(float):
    """Keep the original JSON number lexeme alongside legacy binary64."""
    def __new__(cls, literal):
        result = super().__new__(cls, literal)
        result.literal = literal
        return result

def strict_loads(data, preserve_literals=False):
    return json.loads(data, object_pairs_hook=unique_pairs, parse_constant=reject_constant,
                      parse_float=SourceFloat if preserve_literals else float)

def strict_decoder():
    return json.JSONDecoder(object_pairs_hook=unique_pairs, parse_constant=reject_constant)

def price(value):
    return (type(value) is int or isinstance(value, float)) and math.isfinite(value) and value >= 0

def require(ok, message):
    if not ok:
        raise ValueError(message)

def exact_decimal(value, meta=None):
    literal = (meta or {}).get("source_decimal", getattr(value, "literal", str(value)))
    require(isinstance(literal, str) and len(literal) <= 128, "Invalid decimal source literal")
    result = Decimal(literal)
    require(result.is_finite() and result >= 0 and float(result) == value, "Source decimal mismatch")
    return result

def validate_source_price(value, metadata):
    if "source_decimal" in metadata:
        require(value is not None, "Missing price has a decimal source")
        exact_decimal(value, metadata)

def validate_snapshot(data, categories, forms):
    require(isinstance(data, dict), "Invalid snapshot root")
    counts = data["counts"]
    require(set(counts) == set(categories) | {"total"}, "Category count keys")
    require(all(type(n) is int and n > 0 for n in counts.values()), "Invalid counts")
    require(counts["total"] == sum(counts[k] for k in categories), "Total mismatch")
    validate_times(data)
    currency = data["currency"]
    require(data.get("schema_version") == "3.0", "Invalid schema version")
    require(currency == {"base": "Shark", "units_per_shark": {"Shark": 1}}
            and price(currency["units_per_shark"]["Shark"]), "Expected only Shark currency")
    seen = set()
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
            require(not OTHER_CURRENCY_FIELDS.intersection(x), "Unexpected non-Shark fields")
            base = x["base_value"]
            require((base is None and cat != "pets") or price(base), "Invalid Shark base price")
            price_sources = x.get("price_sources", {})
            validate_source_price(base, price_sources.get("base", {}))
            if cat == "pets":
                require(set(x["forms"]) == set(forms), "Invalid forms")
                require(x["forms"]["Normal"] == base, "Normal mismatch")
                for form in forms:
                    value = x["forms"][form]
                    require(price(value), "Invalid or missing pet form")
                    validate_source_price(value, price_sources.get("forms", {}).get(form, {}))
    return True

def price_map(data, categories):
    out = {}
    for cat in categories:
        for x in data.get(cat, []):
            for form, v in x.get("forms", {"base": x["base_value"]}).items():
                out[(cat, x["id"], form)] = v
    return out

def catalogue_fingerprint(catalogue):
    # Stable against item ordering but detects changes in raw source fields.
    stable = {**catalogue, "pets": sorted(catalogue["pets"], key=lambda row: row["id"])}
    def exact(value):
        if isinstance(value, SourceFloat):
            return ["source-number", str(Decimal(value.literal))]
        if isinstance(value, dict):
            return {k: exact(v) for k, v in value.items()}
        if isinstance(value, list):
            return [exact(v) for v in value]
        return value
    return sha256(json.dumps(exact(stable), sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                             allow_nan=False).encode("utf-8")).hexdigest()

def snapshot_conflict(previous, current, categories):
    before, after = previous.get("source", {}), current.get("source", {})
    if not before or any(before.get(k) != after.get(k) for k in ("version", "key")):
        return False
    old_hash, new_hash = before.get("catalogue_sha256"), after.get("catalogue_sha256")
    return ((old_hash is not None and old_hash != new_hash)
            or price_map(previous, categories) != price_map(current, categories))

def validate_times(data, previous=None, now=None):
    now = now or datetime.now(timezone.utc)
    def parse(value):
        dt = datetime.fromisoformat(value)
        require(dt.tzinfo is not None, "Timestamp lacks timezone")
        require(dt <= now + timedelta(seconds=120), "Future timestamp")
        return dt
    checked = parse(data["checked_at"])
    require(parse(data["updated_at"]) == checked, "updated_at / checked_at mismatch")
    updated = parse(data["data_updated_at"])
    require(updated <= checked, "Data timestamp after verification")
    if previous and previous.get("updated_at"):
        last = parse(previous.get("checked_at", previous["updated_at"]))
        last_data = parse(previous.get("data_updated_at", previous["updated_at"]))
        require(last_data <= last, "Previous timestamps inconsistent")
        require(checked >= last and updated >= last_data, "Timestamp rollback")
    return True

def anomalies(old, new, categories):
    a, b = price_map(old, categories), price_map(new, categories)
    flagged = {}
    comparable = [k for k in b if k in a and price(a[k]) and price(b[k])]
    up, down = [], []
    for k in comparable:
        x, y = a[k], b[k]
        if x == y:
            continue
        if min(x, y) == 0 or max(x, y) >= 5 * min(x, y):
            flagged[k] = y
        if x > 0 and y >= 1.1 * x:
            up.append(k)
        elif x > 0 and y <= 0.9 * x:
            down.append(k)
    threshold = max(20, math.ceil(len({k[:2] for k in comparable}) * 0.10))
    for group in (up, down):
        if len({k[:2] for k in group}) >= threshold:
            flagged.update({k: b[k] for k in group})
    for cat in categories:
        count = len({k[:2] for k in comparable if k[0] == cat})
        threshold = max(3, math.ceil(count * 0.20))
        for group in (up, down):
            subset = [k for k in group if k[0] == cat]
            if len({k[:2] for k in subset}) >= threshold:
                flagged.update({k: b[k] for k in subset})
    return flagged
