#!/usr/bin/env python3
"""Export the public Elvebredd Adopt Me calculator catalogue in Shark and Frost."""

import argparse
import hashlib
import json
import math
import os
import re
import sys
import time
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from valuation import annotate_matching, verify_export, frost_decimal
from integrity import strict_loads, strict_decoder, validate_snapshot, anomalies, price_map, validate_times, catalogue_fingerprint, snapshot_conflict

BASE_URL = "https://elvebredd.com"
CALCULATOR = BASE_URL + "/adopt-me-calculator"
MAX_BYTES = 8 * 1024 * 1024
CATEGORIES = {
    "pets": "pets",
    "food": "food",
    "pet wear": "accessories",
    "gifts": "gifts",
    "eggs": "eggs",
    "strollers": "strollers",
    "vehicles": "vehicles",
    "toys": "toys",
    "stickers": "stickers",
    "other": "other",
}
FORMS = (
    ("Normal", "rvalue", "nopotion"), ("R", "rvalue", "ride"),
    ("F", "rvalue", "fly"), ("FR", "rvalue", "fly&ride"),
    ("N", "nvalue", "nopotion"), ("NR", "nvalue", "ride"),
    ("NF", "nvalue", "fly"), ("NFR", "nvalue", "fly&ride"),
    ("M", "mvalue", "nopotion"), ("MR", "mvalue", "ride"),
    ("MF", "mvalue", "fly"), ("MFR", "mvalue", "fly&ride"),
)
DECODER = strict_decoder()
FLIGHT_PUSH = "self.__next_f.push("
ASSET_PATH = re.compile(r"/_next/static/chunks/[A-Za-z0-9_.-]+\.js(?:\?dpl=[A-Za-z0-9-]+)?")
RULES_MODULE = re.compile(rb'50776,196063,e=>\{.*?\],50776\)\}', re.DOTALL)
RULES_HASH = "9e918858b544fcf36f1be5a72687dccdcbf469564e7a2b9ddc3588f1faf01b12"
# Minified variable names can change without altering the arithmetic.
# Require connected call sites with the same rule export, anchor, and denominator.
# The separately pinned pricing module is still verified byte-for-byte.
JS_ID = rb"[A-Za-z_$][A-Za-z0-9_$]*"
DRAGON_SITE = re.compile(rb"(?P<dragon>"+JS_ID+rb")="+JS_ID+rb'\.find\((?P<row>'+JS_ID+rb')=>(?:"Frost Dragon"===(?P=row)\.name|(?P=row)\.name==="Frost Dragon")\)(?:\|\|null|\?\?null)')
MEMO_DRAGON_SITE = re.compile(rb"(?P<dragon>"+JS_ID+rb")=\(0,"+JS_ID+rb"\."+JS_ID+rb'\)\(\(\)=>"Adopt Me"===(?P<game>'+JS_ID+rb')&&(?P<rows>'+JS_ID+rb')\.find\((?P<row>'+JS_ID+rb')=>"Frost Dragon"===(?P=row)\.name\)\|\|null,\[(?P=game),(?P=rows)\]\)')

ITEM_SITE = re.compile(rb"\(0,(?P<module>"+JS_ID+rb")\.U\)\((?P<row>"+JS_ID+rb"),\(0,(?P=module)\.I\)\((?P=row),"+JS_ID+rb"\),!1\)")
RATE_SITE = re.compile(rb"(?P<rate>"+JS_ID+rb")=\(0,(?P<module>"+JS_ID+rb")\.O\)\((?P<dragon>"+JS_ID+rb")\)\|\|1")
TOTAL_SITE = re.compile(rb'(?P<secondary>'+JS_ID+rb')="Adopt Me"==='+JS_ID+rb'\?(?P<primary>'+JS_ID+rb')/Math\.max\(1,(?P<rate>'+JS_ID+rb')\|\|1\):(?P=primary);return\{primaryValue:(?P=primary),secondaryValue:(?P=secondary)')


def calculator_contract(bundle: bytes) -> bool:
    dragons = {m["dragon"] for pattern in (DRAGON_SITE, MEMO_DRAGON_SITE)
               for m in pattern.finditer(bundle)}
    modules = {m["module"] for m in ITEM_SITE.finditer(bundle)}
    totals = {m["rate"] for m in TOTAL_SITE.finditer(bundle)}
    return any(m["dragon"] in dragons and m["module"] in modules and m["rate"] in totals
               for m in RATE_SITE.finditer(bundle))



def fetch(url: str, media_types: set[str]) -> bytes:
    request = Request(url, headers={"User-Agent": "elvebreddvalue/1.0"})
    for attempt in range(3):
        try:
            with urlopen(request, timeout=12) as response:
                if response.geturl() != url or response.headers.get_content_type() not in media_types:
                    raise ValueError(f"Elvebredd returned an unexpected response for {url}")
                data = response.read(MAX_BYTES + 1)
                if not 0 < len(data) <= MAX_BYTES:
                    raise ValueError(f"Unexpected response size for {url}")
                return data
        except HTTPError as exc:
            if exc.code not in (500, 502, 503, 504) or attempt == 2:
                raise
        except (URLError, TimeoutError):
            if attempt == 2:
                raise
        time.sleep(2 ** attempt)
    raise RuntimeError("HTTP retry limit exceeded")


class CalculatorHTML(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.flight = []

    def handle_data(self, data: str) -> None:
        if not data.startswith(FLIGHT_PUSH):
            return
        chunk, end = DECODER.raw_decode(data, len(FLIGHT_PUSH))
        if data[end:].startswith(")") and isinstance(chunk, list) and chunk[:1] == [1]:
            if len(chunk) == 2 and isinstance(chunk[1], str):
                self.flight.append(chunk[1])


def parse_catalog(page: bytes) -> tuple[dict, list[str]]:
    parser = CalculatorHTML()
    parser.feed(page.decode("utf-8"))
    parser.close()
    records = {}
    for line in "".join(parser.flight).split("\n"):
        record_id, separator, payload = line.partition(":")
        if separator and re.fullmatch(r"[0-9a-f]+", record_id):
            records[record_id] = payload

    candidates = []
    for payload in records.values():
        if not payload.startswith("[") or '"catalog":' not in payload:
            continue
        model = strict_loads(payload, preserve_literals=True)
        if len(model) == 4 and isinstance(model[1], str) and model[1].startswith("$L"):
            props = model[3]
            if isinstance(props, dict) and isinstance(props.get("catalog"), dict):
                candidates.append((props["catalog"], model[1][2:]))
    if len(candidates) != 1:
        raise ValueError("Expected one catalogue in the public calculator page")

    catalogue, component = candidates[0]
    definition = records.get(component, "")
    if not definition.startswith("I"):
        raise ValueError("Calculator script list was not found")
    imported = strict_loads(definition[1:])
    if not isinstance(imported, list) or len(imported) < 2 or not isinstance(imported[1], list):
        raise ValueError("Malformed calculator script list")
    dependencies = imported[1]
    scripts = []
    for reference in dependencies:
        if not isinstance(reference, str):
            raise ValueError("Malformed calculator script reference")
        literal = records.get(reference.removeprefix("$"), "")
        if literal.startswith('"'):
            path = strict_loads(literal)
            if ASSET_PATH.fullmatch(path):
                scripts.append(path)
    if not scripts:
        raise ValueError("No public calculator scripts found")
    return catalogue, list(dict.fromkeys(scripts))


def verify_source(scripts: list[str]) -> tuple[str, str]:
    calculator_asset = None
    rules_asset = None
    for path in reversed(scripts):
        bundle = fetch(BASE_URL + path, {"application/javascript", "text/javascript"})
        if rules_asset is None and (match := RULES_MODULE.search(bundle)):
            observed_hash = hashlib.sha256(match[0]).hexdigest()
            if observed_hash != RULES_HASH:
                raise ValueError(f"Elvebredd item price rules changed. Review them before publication. "
                                 f"asset={path}; expected_sha256={RULES_HASH}; observed_sha256={observed_hash}; "
                                 f"module_bytes={len(match[0])}")
            rules_asset = path
        if calculator_asset is None:
            if calculator_contract(bundle):
                calculator_asset = path
            elif b"primaryValue" in bundle or b"Frost Dragon" in bundle:
                # Report structural evidence only; do not print or commit third-party JS.
                print("Calculator structural diagnostic:", path,
                      "dragon", len(list(DRAGON_SITE.finditer(bundle))),
                      "item", len(list(ITEM_SITE.finditer(bundle))),
                      "rate", len(list(RATE_SITE.finditer(bundle))),
                      "total", len(list(TOTAL_SITE.finditer(bundle))),
                      "primaryValue", bundle.count(b"primaryValue"),
                      "secondaryValue", bundle.count(b"secondaryValue"),
                      "Math.max", bundle.count(b"Math.max"),
                      "Frost-name-literals", bundle.count(b'"Frost Dragon"'), flush=True)
                # Anonymized token shapes identify structural changes, not upstream code.
                for hit in list(re.finditer(rb'"Frost Dragon"', bundle))[:4]:
                    fragment = bundle[max(0, hit.start()-75):hit.end()+55]
                    fragment = fragment.replace(b'"Frost Dragon"', b'"ANCHOR"')
                    shape = re.sub(rb'[A-Za-z_$][A-Za-z0-9_$]*',
                                   lambda m: m[0] if m[0] in (b"find", b"name", b"null", b"ANCHOR") else b"_", fragment)
                    print("Anchor token shape:", repr(shape), flush=True)
        if rules_asset is not None and calculator_asset is not None:
            return rules_asset, calculator_asset
    raise ValueError("Could not verify the current Elvebredd pricing and currency formulas")


def number(value: object) -> int | float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(f"Invalid source price: {value!r}")
    return value


def shark_price_source(row: dict, field: str):
    for key in (field, "rvalue", "value"):
        value = number(row.get(key))
        if value is not None:
            meta = {"field": key, "status": "source" if key == field else "fallback"}
            if hasattr(value, "literal"):
                from decimal import Decimal
                if Decimal(value.literal) != Decimal(str(value)):
                    meta["source_decimal"] = value.literal
            return value, meta
    return None, {"field": None, "status": "missing"}


def shark_price(row: dict, field: str) -> int | float | None:
    return shark_price_source(row, field)[0]


def read_rows(catalogue: dict) -> dict[str, list[dict]]:
    declared_count, rows = catalogue.get("count"), catalogue.get("pets")
    if type(declared_count) is not int or not isinstance(rows, list) or len(rows) != declared_count:
        raise ValueError("Catalogue count does not match its item list")
    groups = {key: [] for key in CATEGORIES.values()}
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Malformed catalogue item")
        item_id, kind, name = row.get("id"), row.get("type"), row.get("name")
        if type(item_id) is not int or item_id < 0 or item_id in seen:
            raise ValueError(f"Invalid or duplicate catalogue ID: {item_id!r}")
        if kind not in CATEGORIES or not isinstance(name, str) or not name.strip():
            raise ValueError(f"Unknown category or missing name at ID {item_id}")
        if type(row.get("hidden", False)) is not bool or type(row.get("onlyRegular", False)) is not bool:
            raise ValueError(f"Unexpected flags at ID {item_id}")
        seen.add(item_id)
        groups[CATEGORIES[kind]].append(row)
    if any(not group for group in groups.values()):
        raise ValueError("At least one Elvebredd category is empty")
    return groups


def build_snapshot(catalogue: dict, rules_asset: str, calculator_asset: str) -> dict:
    groups = read_rows(catalogue)
    dragons = [row for row in groups["pets"] if row["name"] == "Frost Dragon" and not row.get("hidden")]
    if len(dragons) != 1:
        raise ValueError("Expected exactly one Frost Dragon for the Frost exchange rate")
    dragon = dragons[0]
    frost_in_shark, frost_provenance = shark_price_source(dragon, "rvalue - fly&ride")
    if number(frost_in_shark) is None or frost_in_shark < 1:
        raise ValueError("Missing or invalid Frost exchange rate")

    version, key = catalogue.get("version"), catalogue.get("key")
    if type(version) is not int or version < 0 or not isinstance(key, str) or not key:
        raise ValueError("Missing Elvebredd catalogue version")
    result = {}
    for category, rows in groups.items():
        items = []
        for row in rows:
            base, provenance = shark_price_source(row, "rvalue - nopotion")
            item = {
                "id": row["id"],
                "name": row["name"],
                "rarity": row.get("rarity"),
                "hidden": row.get("hidden", False),
                "status": row.get("status"),
                "price_unit": "Shark",
                "base_value": base,
                "frost_value": base / frost_in_shark if base is not None else None,
                "frost_value_decimal": frost_decimal(base, frost_in_shark),
                "price_sources": {"base": provenance},
            }
            if category == "pets" and row.get("onlyRegular"):
                raise ValueError(f"Pet ID {row['id']} has onlyRegular=true; current API requires 12 numeric forms. No forms fabricated.")
            if category == "pets":
                extracted = {form: shark_price_source(row, f"{tier} - {potion}") for form, tier, potion in FORMS}
                forms = {form: pair[0] for form, pair in extracted.items()}
                item["price_sources"]["forms"] = {form: pair[1] for form, pair in extracted.items()}
                item["forms"] = forms
                item["frost_forms_decimal"] = {form: frost_decimal(value, frost_in_shark) for form, value in forms.items()}
                item["frost_forms"] = {
                    form: value / frost_in_shark if value is not None else None
                    for form, value in forms.items()
                }
            items.append(item)
        if not any(item["base_value"] is not None for item in items):
            raise ValueError(f"No valid prices in {category}")
        result[category] = sorted(items, key=lambda item: item["id"])
    annotate_matching(result)
    counts = {category: len(items) for category, items in result.items()}
    checked_at = datetime.now(timezone.utc).isoformat()
    snapshot = {
        "schema_version": "2.1",
        "formula_version": "elvebredd-" + RULES_HASH,
        "updated_at": checked_at,
        "checked_at": checked_at,
        "data_updated_at": checked_at,
        "calculation": {
            "base_unit": "Shark",
            "item_value": "base_value",
            "pet_form_value": "forms",
            "frost_total": "sum_shark_then_divide_by_frost_in_shark",
            "display_rounding": "not_verified",
            "decimal_frost_fields": ["frost_value_decimal", "frost_forms_decimal"],
            "legacy_frost_fields": "source_number_division",
        },
        "counts": {**counts, "total": sum(counts.values())},
        **result,
        "currency": {
            "base": "Shark",
            "units_per_shark": {"Shark": 1, "Frost": 1 / frost_in_shark},
            "frost_in_shark": frost_in_shark,
            "frost_reference_id": dragon["id"],
            "frost_price_source": frost_provenance,
        },
        "source": {
            "catalogue": CALCULATOR,
            "version": version,
            "key": key,
            "catalogue_sha256": catalogue_fingerprint(catalogue),
            "rules": BASE_URL + rules_asset,
            "calculator": BASE_URL + calculator_asset,
        },
    }


    verify_export(catalogue, snapshot, CATEGORIES.values(), FORMS)
    validate_snapshot(snapshot, CATEGORIES.values(), [form for form, _, _ in FORMS])
    return snapshot


def validate_update(previous: dict, current: dict, approved_removals=()) -> None:
    approved = set(approved_removals)
    if current["source"]["version"] < previous.get("source", {}).get("version", -1):
        raise ValueError("Elvebredd returned an older catalogue")
    for category in CATEGORIES.values():
        new_items = {item["id"]: item for item in current[category]}
        for item in previous.get(category, []):
            replacement = new_items.get(item["id"])
            if replacement is None:
                if f"{category}:{item['id']}" in approved:
                    continue
                raise ValueError(f"Published ID {item['id']} disappeared from {category}")
            if item["base_value"] is not None and replacement["base_value"] is None:
                raise ValueError(f"Published price disappeared for {item['name']}")
            for form, value in item.get("forms", {}).items():
                if value is not None and replacement.get("forms", {}).get(form) is None:
                    raise ValueError(f"Published form {form} disappeared for {item['name']}")


def publish(output: Path, snapshot: dict, approved_removals=()) -> bool:
    previous = {}
    if output.exists():
        previous = strict_loads(output.read_bytes())
        if not isinstance(previous, dict):
            raise ValueError("The previous snapshot is not a JSON object")
        validate_update(previous, snapshot, approved_removals)
        data_keys = (*CATEGORIES.values(), "currency", "counts", "calculation")
        if all(previous.get(key) == snapshot[key] for key in data_keys):
            snapshot["data_updated_at"] = previous.get("data_updated_at", previous["updated_at"])
            print("Prices unchanged; successful check timestamp refreshed")
    validate_times(snapshot, previous)
    validate_snapshot(snapshot, CATEGORIES.values(), [form for form, _, _ in FORMS])
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(snapshot, stream, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("values.json"))
    parser.add_argument("--reference-dir", type=Path, help="Temporary original-module evidence for independent CI verification")
    parser.add_argument("--allow-removal", action="append", default=[], metavar="CATEGORY:ID")
    args = parser.parse_args()
    try:
        if any(not any(token.startswith(key + ":") and token[len(key)+1:].isascii()
                       and token[len(key)+1:].isdigit() for key in CATEGORIES.values())
               for token in args.allow_removal):
            raise ValueError("Invalid --allow-removal CATEGORY:ID")
        catalogue, scripts = parse_catalog(fetch(CALCULATOR, {"text/html"}))
        # Diagnostic only: raw source values are not independently verified and never published here.
        dragons = [row for row in catalogue.get("pets", []) if isinstance(row, dict)
                   and row.get("name") == "Frost Dragon" and row.get("type") == "pets"]
        if len(dragons) == 1:
            dragon = dragons[0]
            raw_anchor = dragon.get("rvalue - fly&ride")
            if isinstance(raw_anchor, (int, float)) and not isinstance(raw_anchor, bool) and math.isfinite(raw_anchor):
                print(f"Source diagnostic (unverified): catalogue_version={catalogue.get('version')!r}; "
                      f"Frost Dragon FR raw Shark={raw_anchor}; id={dragon.get('id')!r}", flush=True)
        rules_asset, calculator_asset = verify_source(scripts)
        snapshot = build_snapshot(catalogue, rules_asset, calculator_asset)
        previous = strict_loads(args.output.read_bytes()) if args.output.exists() else {}
        flagged = anomalies(previous, snapshot, CATEGORIES.values())
        old_rate = previous.get("currency", {}).get("frost_in_shark")
        new_rate = snapshot["currency"]["frost_in_shark"]
        rate_changed = old_rate is not None and old_rate != new_rate
        conflict = snapshot_conflict(previous, snapshot, CATEGORIES.values())
        if flagged or rate_changed or conflict:
            print(f"Confirming {len(flagged)} unusual changes; rate={rate_changed}; same-version conflict={conflict}")
            again, again_scripts = parse_catalog(fetch(CALCULATOR, {"text/html"}))
            again_rules, again_calculator = verify_source(again_scripts)
            confirmed = build_snapshot(again, again_rules, again_calculator)
            before = price_map(snapshot, CATEGORIES.values())
            final_flags = anomalies(previous, confirmed, CATEGORIES.values())
            final_conflict = snapshot_conflict(previous, confirmed, CATEGORIES.values())
            if (snapshot["currency"] != confirmed["currency"]
                    or snapshot["source"]["version"] != confirmed["source"]["version"]
                    or snapshot["source"]["key"] != confirmed["source"]["key"]
                    or any(before.get(key) != value for key, value in final_flags.items())
                    or (final_conflict and snapshot["source"]["catalogue_sha256"] != confirmed["source"]["catalogue_sha256"])):
                raise ValueError("Unconfirmed anomalies or same-version conflict; retry next scheduled run")
            snapshot = confirmed
            catalogue, rules_asset, calculator_asset = again, again_rules, again_calculator
            print("Unusual prices confirmed by repeated collection")
        if args.reference_dir is not None:
            evidence = args.reference_dir
            paths = [evidence / "rules-module.js", evidence / "catalogue.json"]
            if args.output.resolve() in {p.resolve() for p in paths}:
                raise ValueError("Output collides with temporary evidence")
            bundle = fetch(BASE_URL + rules_asset, {"application/javascript", "text/javascript"})
            module = RULES_MODULE.search(bundle)
            if not module or hashlib.sha256(module[0]).hexdigest() != RULES_HASH:
                raise ValueError("Original rules changed before independent verification")
            evidence.mkdir(parents=True, exist_ok=True)
            paths[0].write_bytes(module[0])
            paths[1].write_text(json.dumps(catalogue, ensure_ascii=False, allow_nan=False), encoding="utf-8")
        if publish(args.output, snapshot, args.allow_removal):
            print(f"Published {snapshot['counts']['total']} items to {args.output}")
        else:
            print("Elvebredd prices and catalogue are unchanged")
    except (OSError, ValueError, TypeError, KeyError, OverflowError) as exc:
        print(f"Update stopped: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
