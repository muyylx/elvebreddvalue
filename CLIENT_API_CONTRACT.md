# Elvebredd API/client contract, schema 3.0

Use stable IDs, category and exact form (`Normal`, `R`, `F`, `FR`, `N`, `NR`, `NF`, `NFR`, `M`, `MR`, `MF`, `MFR`). Keep unknown prices unavailable and resolve ambiguous candidates by verified identity. Use the reviewed crosswalk and `canonical_id` for supported cross-source matches.

## Shark valuation

Schema `3.0` exports one currency. Prices are in `base_value` and the exact pet form at `forms[form]`. The root `currency` value is `{"base":"Shark","units_per_shark":{"Shark":1}}`.

For calculator parity, sum Shark prices as JavaScript Number values in selection order. For display, apply `(Math.round(100 * total) / 100).toFixed(2)` and trim trailing zeroes. `calculation.browser_shark_total` describes this method. A null price marks a trade incomplete. Zero is valid when the source provides it explicitly. The oracle verifies the original absolute difference and direction comparator for catalog items. Profit percentages and manual adjustments remain outside the oracle.

Metadata in `identifiable` and `matchable` concerns a record's identity. `valuable`, `price_available` and per-form availability concern known prices. Require identity and an available selected price. Exclude `hidden`, `technical_placeholder` and ambiguous candidates from automatic matching. `match_candidate_ids` and `loose_match_candidate_ids` identify suggestions within a category. `price_sources` records the source field and whether the price came from the selected form, a verified fallback or missing data.

Use `Authorization` or `X-API-Key` for HTTP requests. Keep the cached complete JSON and ETag together. Send `If-None-Match` only when a valid local body exists. On 304, reuse the saved body and refresh its verification time and freshness from `X-Data-Checked-At`, `X-Data-Updated-At`, `X-Data-Status` and the age headers. On 200, validate and atomically replace the cached body. On errors, preserve the last verified local copy with its age and status. The weak ETag changes with price or metadata content. `X-Price-Revision`, `X-Metadata-Revision` and the schema, formula, API and Worker versions identify distinct revisions. The current API requires twelve numeric pet forms. Publishing a pet with unknown form prices or `onlyRegular` requires coordinated client and API support.

`verification.json` records the exact staged candidate SHA-256, repository Worker revisions and original Shark oracle diagnostics. Core pricing checks require strict equality. Source-null entries remain null even if the original item function returns zero. The report records each ID, name, visibility, raw pricing fields and original result. A visible entry with an unknown price supports identification only, and a trade containing it remains incomplete. The 100,000-trade exercise uses the pinned original item evaluator, aggregation order, total display formatter, side difference and direction for catalog items.

## Verification scope and refresh hardening

Name lookup must require known category, auto_name_matchable === true, exactly one verified exact candidate, and no loose ambiguity. Absent metadata or ambiguity requires verified ID or manual resolution. A stable-ID match is not a name guess. Unknown prices remain null. The report separately counts original fields, fallback and missing positions (Normal not counted twice), and lists ambiguous records.

On 304 without a valid local body, issue an unconditional request. Set READY only with valid freshness headers. On a stale 304, retain stale status and update freshness metadata independently of the cached JSON. Worker refreshes serialize within each isolate.

Manual live verification requires the repository Actions secret `VALUES_API_KEY`. It compares the authenticated live response bytes to the published report and detects a stale or different response. The offline JavaScript oracle verifies total aggregation, formatting, side difference and direction for catalog item trades. Profit percentages and manual adjustments remain outside the audit scope.
