# Elvebredd Values

Выгрузка публичного каталога Adopt Me из [калькулятора Elvebredd](https://elvebredd.com/adopt-me-calculator).

[Актуальный values.json](https://raw.githubusercontent.com/muyylx/elvebreddvalue/main/values.json)

## Как читать цены

| Поле | Значение |
|---|---|
| `base_value` | Цена предмета в Shark. У питомца это цена обычной формы без зелий. |
| `frost_value` | Та же цена в Frost до округления интерфейса. |
| `forms` | Цены 12 форм питомца в Shark. |
| `frost_forms` | Цены тех же форм в Frost до округления интерфейса. |
| `currency.frost_in_shark` | Текущая цена Frost Dragon FR в Shark. Для перевода суммы в Frost разделите её на это число. |

Поля `forms` и `frost_forms` содержат ключи `Normal`, `R`, `F`, `FR`, `N`, `NR`, `NF`, `NFR`, `M`, `MR`, `MF` и `MFR` для питомцев с выбором формы. Если сайт указывает только базовую цену, применяется тот же порядок подстановки, что в калькуляторе. `null` обозначает цену, которой источник не предоставил. `hidden: true` помечает скрытые позиции, присутствующие в публичных данных.

Категории `pets`, `food`, `accessories`, `gifts`, `eggs`, `strollers`, `vehicles`, `toys`, `stickers` и `other` включают исходные ID. Для поиска используйте ID, поскольку имена могут повторяться. Зелья Elvebredd находятся в `other`.

## Обновление

GitHub Actions проверяет каталог каждый час на 17-й минуте UTC. Ручной запуск доступен через **Actions → Update values → Run workflow**. Новый коммит создаётся после каждой успешной проверки, даже если цены не изменились. При ошибке загрузки, изменении правил калькулятора или пропаже прежних цен сохраняется последняя успешная выгрузка.

Для локального запуска используйте Python 3.10 или новее.

```bash
python3 scraper.py --output values.json
```

## Valuation and matching integrity

`checked_at` and the backward-compatible `updated_at` identify the last successful verified collection. `data_updated_at` tracks the last change to exported data. The new `price_sources` object identifies the actual source field selected for each price and distinguishes source, fallback and missing values. The independent oracle checks the original selection order. A missing no-potion form tries the published price for its own level before the regular price and `value`. A missing variant with a potion tries the regular price and then `value`. Source float literals and numeric Frost fields retain the original Number semantics. For browser parity, sum the Shark values or the converted Frost values row by row in selection order, then round the total with `Math.round(100 * total) / 100` and trim display zeros. `valuation.trade_totals` remains available for the separate decimal calculation.

Matching is by category and stable ID. `matchable` excludes hidden records and placeholder names, `match_candidate_ids` lists visible IDs sharing a normalized name in the same category, and `match_ambiguous` requires explicit resolution. `price_available` distinguishes zero from missing prices. Cross-source identity is available only where `canonical_id` comes from the reviewed crosswalk. Similar strings alone do not identify an item. All original rows and price fields remain available.

Scheduled publication accepts missing IDs after a matching second read of a newer source catalogue. An ID moving to a different category retains its history. The `--allow-removal CATEGORY:ID` option remains available for explicitly reviewed removals. Run offline checks using `python3 -B -m unittest discover -s tests`. Every export additionally checks IDs, source fields, provenance, conversion and compatibility with the existing API. This is a raw-catalogue consistency check, not a live website oracle.

## Additional safeguards

Strict decoding rejects duplicate keys and non-standard JSON numeric constants. A final independent schema validator checks category counts, global ID uniqueness, price types, missing-price pairs, all pet forms, Normal/base consistency and the Frost reference. The selected Frost source field is recorded, and its output must equal exported Frost Dragon FR. A future onlyRegular pet fails closed rather than fabricating unsupported form prices or publishing a snapshot rejected by the current Worker. This compatibility stop requires a coordinated API/client update when an actual such record appears.

Fivefold price moves, transitions between zero and nonzero, and Frost rate changes trigger a second source collection. A matching second collection permits genuine changes of any magnitude; disagreement prevents publication until a later run. This is an operational anomaly heuristic, not a proof of market accuracy. The publication audit executes the original calculator's total display formatter. Profit and W/F/L presentation are outside this verification. Source prices and nulls are untouched.

Exact decimal Frost text is supplemental; legacy numeric fields deliberately retain the original Number division semantics and source literals. Loose punctuation-insensitive keys are candidate hints only, never automatic aliases; identity and price availability are separate. A SHA-256 fingerprint of the raw catalogue detects same-key/version conflicts and requires an independent second collection before acceptance (a stable real change is not permanently blocked). Mass shifts (10% price movement, at least 10% of comparable IDs and minimum 20 IDs) trigger confirmation. The timestamp validator rejects inconsistent order, rollback and future dates beyond five minutes. PR CI now also runs full live collection in a temporary directory. Null pet forms and onlyRegular still require a coordinated versioned API/client migration; they cannot safely be sent to the existing Worker schema.

## Compact snapshots and safety

Snapshots use lossless compact JSON serialization. `schema_version` and `formula_version` are distinct. Client clock skew is limited to 120 seconds. Category-level unusual moves trigger a second collection (20% of comparable distinct items, minimum 3, moving 10% or more in the same direction). The second candidate is checked independently; only anomalous values and source consistency must agree, ordinary price movements need not be identical. Original numeric lexemes are preserved when binary64 would lose digits; decimal Frost is derived from those lexemes and checked before publication. The four identified Add placeholders are preserved with an explicit exclusion flag. Legacy numeric fields retain Number semantics.

## Independent original-calculator oracle

Scheduled publication now stages a candidate outside the repository, captures the exact source catalogue and pinned JavaScript pricing module from that successful scan, and executes the original item selection, pricing and Frost-rate functions in Node. The generated file is checked against the Worker contract before replacing values.json. The oracle tests every available item/form and 100,000 seeded two-sided trades. Missing source prices stay null even when the original evaluator returns zero; such cases are counted separately. The trade stress tests execute the original Shark and Frost reducer, total formatter, side difference and direction. The tests cover catalog item trades. They exclude manual adjustments and profit presentation. No original third-party bundles are committed. All failures stop publication.
