"""Additive valuation metadata and exact decimal trade arithmetic.

Source price literals are retained; this module never rounds source prices or
claims that a missing field has a verified value.
"""
from decimal import Decimal, localcontext
import math
import unicodedata


def match_name(name):
    return " ".join(unicodedata.normalize("NFKC", name).casefold().split())


def loose_match_name(name):
    # Candidate discovery only: punctuation and spacing must never merge IDs.
    return "".join(ch for ch in match_name(name) if ch.isalnum())


def annotate_matching(groups):
    for rows in groups.values():
        groups_by_name = {}
        loose_groups = {}
        for item in rows:
            key = match_name(item["name"])
            technical = item["id"] in {2660, 2661, 3408, 3409} and key in {"add", "big add", "add small", "add big"}
            item["technical_placeholder"] = technical
            eligible = not item["hidden"] and bool(key) and key not in {"nan", "none"} and not technical
            loose = loose_match_name(item["name"])
            item["match_name"] = key
            item["loose_match_name"] = loose
            item["identifiable"] = eligible
            item["matchable"] = eligible
            item["price_available"] = item["base_value"] is not None
            item["valuable"] = eligible and item["price_available"]
            if eligible:
                groups_by_name.setdefault(key, []).append(item["id"])
                if loose:
                    loose_groups.setdefault(loose, []).append(item["id"])
        for item in rows:
            candidates = groups_by_name.get(item["match_name"], []) if item["matchable"] else []
            item["match_candidate_ids"] = candidates
            item["match_ambiguous"] = len(candidates) > 1
            loose_candidates = loose_groups.get(item["loose_match_name"], []) if item["identifiable"] else []
            item["loose_match_candidate_ids"] = loose_candidates
            item["loose_match_ambiguous"] = len(loose_candidates) > 1
            # Stable-ID lookup is separate from automatic name resolution.
            item["auto_name_matchable"] = (item["identifiable"] and len(candidates) == 1
                                           and len(loose_candidates) <= 1)
            if "forms" in item:
                item["form_price_available"] = {key: value is not None for key, value in item["forms"].items()}


def decimal_price(value):
    if value is None or isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError("Missing or invalid price")
    result = Decimal(getattr(value, "literal", str(value)))
    if not result.is_finite() or result < 0:
        raise ValueError("Invalid price")
    return result


def frost_decimal(value, frost_in_shark):
    """Supplementary decimal text; legacy numeric Frost still mirrors JS division."""
    if value is None:
        return None
    return str(trade_totals([value], frost_in_shark)[1])


def trade_totals(prices, frost_in_shark):
    """Exact decimal arithmetic, without guessing the website's display rounding."""
    with localcontext() as ctx:
        ctx.prec = 50
        total = sum((decimal_price(price) for price in prices), Decimal(0))
        rate = decimal_price(frost_in_shark)
        if not rate:
            raise ValueError("Invalid Frost exchange rate")
        return total, total / rate


def verify_export(catalogue, snapshot, categories, forms):
    """Independent consistency check against the raw catalogue, not a live UI oracle."""
    originals = {row["id"]: row for row in catalogue["pets"]}
    actual = [item for category in categories for item in snapshot[category]]
    if len(actual) != len(originals) or {item["id"] for item in actual} != originals.keys():
        raise ValueError("Export ID coverage mismatch")
    rate = snapshot["currency"]["frost_in_shark"]

    def check(item, field, value, frost, meta):
        source = originals[item["id"]]
        candidates = [field]
        if field.endswith(" - nopotion"):
            candidates.append(field.removesuffix(" - nopotion"))
        candidates.extend(("rvalue", "value"))
        chosen = next((key for key in candidates if source.get(key) is not None), None)
        expected = source[chosen] if chosen is not None else None
        if value != expected or meta["field"] != chosen:
            raise ValueError(f"Export price/provenance mismatch at ID {item['id']}: {field}")
        status = "missing" if chosen is None else ("source" if chosen == field else "fallback")
        if meta["status"] != status:
            raise ValueError("Export provenance status mismatch")
        if expected is None:
            if frost is not None:
                raise ValueError("Missing price was converted into a number")
        else:
            _, exact = trade_totals([expected], rate)
            if frost is None or not math.isclose(frost, float(exact), rel_tol=1e-15, abs_tol=0):
                raise ValueError("Frost conversion mismatch")

    for category in categories:
        if snapshot["counts"][category] != len(snapshot[category]):
            raise ValueError("Export category count mismatch")
        for item in snapshot[category]:
            check(item, "rvalue - nopotion", item["base_value"], item["frost_value"], item["price_sources"]["base"])
            if category == "pets":
                # Current Cloudflare schema requires all 12 numeric forms.
                if any(item.get("forms", {}).get(form) is None for form, _, _ in forms):
                    raise ValueError(f"Pet ID {item['id']} cannot be served by the current API: missing form")
                for form, tier, potion in forms:
                    check(item, f"{tier} - {potion}", item["forms"][form], item["frost_forms"][form],
                          item["price_sources"]["forms"][form])
    if snapshot["counts"]["total"] != len(actual):
        raise ValueError("Export total count mismatch")
