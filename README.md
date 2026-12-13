# Elvebredd Values

Выгрузка публичного каталога Adopt Me с ценами в Shark. [Калькулятор Elvebredd](https://elvebredd.com/adopt-me-calculator)

[Актуальный values.json](https://raw.githubusercontent.com/muyylx/elvebreddvalue/main/values.json)

## Как читать цены

| Поле | Значение |
|---|---|
| `schema_version` | Версия структуры данных `3.0`. |
| `base_value` | Цена предмета в Shark. У питомца это цена обычной формы без зелий. |
| `forms` | Цены 12 форм питомца в Shark. |
| `currency` | `{"base":"Shark","units_per_shark":{"Shark":1}}` |

Поле `forms` содержит ключи `Normal`, `R`, `F`, `FR`, `N`, `NR`, `NF`, `NFR`, `M`, `MR`, `MF` и `MFR` для питомцев с выбором формы. Если сайт указывает только базовую цену, применяется тот же порядок подстановки, что в калькуляторе. `null` обозначает отсутствующую цену. `hidden: true` помечает скрытые позиции, присутствующие в публичных данных.

Категории `pets`, `food`, `accessories`, `gifts`, `eggs`, `strollers`, `vehicles`, `toys`, `stickers` и `other` включают исходные ID. Для поиска используйте ID, поскольку имена могут повторяться. Зелья Elvebredd находятся в `other`.

## Обновление

GitHub Actions проверяет каталог каждый час на 17-й минуте UTC. Ручной запуск доступен через **Actions → Update values → Run workflow**. Новый коммит создаётся после каждой успешной проверки, даже если цены не изменились. При ошибке загрузки, изменении правил калькулятора или пропаже прежних цен сохраняется последняя успешная выгрузка.

Для локального запуска используйте Python 3.10 или новее.

```bash
python3 scraper.py --output values.json
```

## Valuation and matching integrity

`checked_at` and the backward-compatible `updated_at` identify the last successful verified collection. `data_updated_at` tracks the last change to exported data. The `price_sources` object identifies the actual source field selected for each price and distinguishes source, fallback and missing values. The independent oracle checks the original selection order. A missing no-potion form tries the published price for its own level before the regular price and `value`. A missing variant with a potion tries the regular price and then `value`. Prices retain JavaScript Number semantics. For calculator parity, sum Shark values row by row in selection order, round the total with `Math.round(100 * total) / 100` and trim display zeros.

Matching is by category and stable ID. `matchable` excludes hidden records and placeholder names, `match_candidate_ids` lists visible IDs sharing a normalized name in the same category, and `match_ambiguous` requires explicit resolution. `price_available` distinguishes zero from missing prices. Cross-source identity is available only where `canonical_id` comes from the reviewed crosswalk. Similar strings alone do not identify an item. All original rows and price fields remain available.

Scheduled publication accepts missing IDs after a matching second read of a newer source catalogue. An ID moving to a different category retains its history. The `--allow-removal CATEGORY:ID` option remains available for explicitly reviewed removals. Run offline checks using `python3 -B -m unittest discover -s tests`. Every export checks IDs, source fields, provenance and compatibility with the repository Worker.

## Additional safeguards

Strict decoding rejects duplicate keys and non-standard JSON numeric constants. A final independent schema validator checks category counts, global ID uniqueness, the Shark currency definition, price types, all pet forms and Normal/base consistency. The current Worker contract requires twelve numeric pet forms. If the source introduces a pet with `onlyRegular`, publication keeps the last verified snapshot until the API and clients support that record.

Fivefold price moves and transitions between zero and nonzero trigger a second source collection. A matching second collection permits verified changes of any magnitude. On disagreement, a later run can recheck the source. The publication audit executes the original calculator's total display formatter. Source prices and nulls retain their meaning.

Loose punctuation-insensitive keys are candidate hints. Resolve identity and price availability separately. A SHA-256 fingerprint of the raw catalogue detects same-key/version conflicts and requires an independent second collection before acceptance. Mass shifts (10% price movement, at least 10% of comparable IDs and minimum 20 IDs) trigger confirmation. The timestamp validator rejects inconsistent order, rollback and future dates. PR CI also runs full live collection in a temporary directory.

## Compact snapshots and safety

Snapshots use lossless compact JSON serialization. `schema_version` and `formula_version` are distinct. Client clock skew is limited to 120 seconds. Category-level unusual moves trigger a second collection (20% of comparable distinct items, minimum 3, moving 10% or more in the same direction). The second candidate is checked independently for agreement on anomalous values and source consistency. `price_sources` preserves original numeric lexemes when binary64 would lose digits. The four identified Add placeholders retain an explicit exclusion flag.

## Independent original-calculator oracle

Scheduled publication stages a candidate outside the repository, captures the exact source catalogue and pinned JavaScript pricing module, and executes the original item selection and Shark pricing functions in Node. The generated file is checked against the repository Worker contract before replacing `values.json`. The oracle tests every available item and form and 100,000 seeded two-sided trades. It compares ordered Shark summation, display formatting, side difference and direction for catalog item trades. Missing source prices stay `null` even when the original evaluator returns zero. Those cases are counted separately. Manual adjustments and profit presentation are outside the audit scope. Captured third-party bundles stay in the temporary verification directory. All failures stop publication.
