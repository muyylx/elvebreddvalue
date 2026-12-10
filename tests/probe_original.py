import json, re, hashlib, sys
from pathlib import Path
from scraper import fetch, parse_catalog, verify_source, build_snapshot, BASE_URL, CALCULATOR, RULES_MODULE, RULES_HASH

def main():
    directory = Path(sys.argv[1])
    cat, scripts = parse_catalog(fetch(CALCULATOR, {"text/html"}))
    rules, calculator = verify_source(scripts)
    data = fetch(BASE_URL + rules, {"application/javascript", "text/javascript"})
    match = RULES_MODULE.search(data)
    if not match or hashlib.sha256(match[0]).hexdigest() != RULES_HASH:
        raise ValueError("Unverified rules module")
    module = match[0].decode("utf8")
    # Diagnostics describe the export registration and function signatures only;
    # no complete third-party asset is printed or committed.
    print("Rules module byte count:", len(match[0]))
    print("Pinned rules module verified")
    print("Original row fields:", sorted(cat["pets"][0]))
    print("Original sample field types:", {k: type(v).__name__ for k,v in cat["pets"][0].items()})
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "rules-module.js").write_text(module, encoding="utf-8")
    (directory / "catalogue.json").write_text(json.dumps(cat, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    candidate = build_snapshot(cat, rules, calculator)
    (directory / "candidate.json").write_text(json.dumps(candidate, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    calc = fetch(BASE_URL + calculator, {"application/javascript", "text/javascript"})
    print("Calculator asset SHA256:", hashlib.sha256(calc).hexdigest())
    for pattern in (rb'\(0,g\.U\)\(t,\(0,g\.I\)\(t,r\),!1\)', rb'primaryValue:c,secondaryValue:u'):
        hit = re.search(pattern, calc)
        if hit:
            print("Call-site context:", calc[max(0,hit.start()-130):hit.end()+100].decode("utf8", errors="replace"))
if __name__ == "__main__":
    main()
