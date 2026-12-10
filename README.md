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

GitHub Actions проверяет каталог каждый час на 17-й минуте UTC. Ручной запуск доступен через **Actions → Update values → Run workflow**. Новый коммит создаётся при изменении данных. При ошибке загрузки, изменении правил калькулятора или пропаже прежних цен сохраняется последняя успешная выгрузка.

Для локального запуска используйте Python 3.10 или новее.

```bash
python3 scraper.py --output values.json
```
