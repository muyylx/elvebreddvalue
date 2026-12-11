"""Attach checked cross-provider identities without reassigning source IDs."""

import json
from pathlib import Path

MAPPING = Path(__file__).with_name("catalog_crosswalk.json")


def attach_canonical_ids(categories: dict, source: str) -> None:
    indexes = {category: {row["id"]: row for row in items} for category, items in categories.items()}
    for match in json.loads(MAPPING.read_bytes())["matches"]:
        expected = match[source]
        row = indexes.get(expected["category"], {}).get(expected["id"])
        if row is not None and row["name"] == expected["name"] and not row.get("hidden", False):
            row["canonical_id"] = match["key"]
