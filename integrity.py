"""Strict JSON, Worker schema compatibility and anomaly confirmation."""
import json
import math
from datetime import datetime, timezone, timedelta
from hashlib import sha256
from decimal import Decimal, localcontext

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

def validate_decimal_conversion(base, converted, rate, meta=None, rate_meta=None):
    if base is None:
        require(converted is None, "Missing price has decimal conversion")
        return
    require(isinstance(converted, str) and len(converted) <= 128, "Invalid decimal conversion")
    with localcontext() as ctx:
        ctx.prec = 50
        require(Decimal(converted) == exact_decimal(base, meta) / exact_decimal(rate, rate_meta),
                "Decimal conversion mismatch")

def validate_snapshot(data, categories, forms):
    require(isinstance(data, dict), "Invalid snapshot root")
    counts = data["counts"]
    require(set(counts) == set(categories) | {"total"}, "Category count keys")
    require(all(type(n) is int and n > 0 for n in counts.values()), "Invalid counts")
    require(counts["total"] == sum(counts[k] for k in categories), "Total mismatch")
    validate_times(data)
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
            if "frost_value_decimal" in x:
                validate_decimal_conversion(base, x["frost_value_decimal"], rate,
                                            x.get("price_sources", {}).get("base"), currency.get("frost_price_source"))
            if cat == "pets":
                require(set(x["forms"]) == set(forms) == set(x["frost_forms"]), "Invalid forms")
                require(x["forms"]["Normal"] == base and x["frost_forms"]["Normal"] == frost, "Normal mismatch")
                for form in forms:
                    v, converted = x["forms"][form], x["frost_forms"][form]
                    require(price(v) and price(converted) and converted == v / rate, "Invalid or missing pet form")
                    if "frost_forms_decimal" in x:
                        validate_decimal_conversion(v, x["frost_forms_decimal"][form], rate,
                                                    x.get("price_sources", {}).get("forms", {}).get(form),
                                                    currency.get("frost_price_source"))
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
