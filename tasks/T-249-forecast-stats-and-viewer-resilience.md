# T-249 — Точная статистика окна/PERT в ProjectForecast, изоляция битого history.json и устранение гонки портов Viewer (DF-25..27, DF-29, A30-P1-10, TEST-02)

Статус: in_progress

## Зона файлов

- `scripts/lib/ProjectForecast.psm1`
- `scripts/lib/ProjectPeriod.psm1`
- `scripts/project-viewer.ps1`
- `tests/project-forecast-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/project-cbr-fx-regressions.ps1`
- `tasks/T-249-forecast-stats-and-viewer-resilience.md`

## Приёмка

- A30-P1-10: Полная валидация полей событий и элементов массива coverage (включая наличие строкового ключа type и корректность интервалов) перенесена внутрь Read-ProjectHistory (ProjectPeriod.psm1), а фильтрация в project-viewer.ps1:1395-1405 защищена так, что битый history.json при валидном decisionView возвращает HTTP 200 со state='partial' и сохранёнными решениями владельца (без HTTP 500).
- DF-25: В ProjectForecast.psm1:217-266 массив событий реально фильтруется по дате относительно окна WindowDays и точки asOf; отсутствующие/неизвестные firstPassClean учитываются отдельно и не раздувают знаменатель; в ответе присутствуют сверяемые numerator/denominator.
- DF-26: У каждой метрики собственные n, покрытие и статус калибровки (общий бейдж не крадёт max(n) у соседней серии); stop rules не активируются до достижения минимального n; метрика pass^k явно сопровождается пометкой предположения независимости.
- DF-27: Оценка PERT в ProjectForecast.psm1:155-189 использует ограниченное распределение в пределах [optimistic, pessimistic] (или явно зажимает квантили с маркировкой approximation=true и полями для backtest).
- DF-29 и TEST-02: Обновление снэпшота в project-viewer.ps1 отдаёт метку времени снимка и при сбое рефреша сохраняет последний валидный снимок с признаком stale; в tests/project-viewer-regressions.ps1 и tests/project-cbr-fx-regressions.ps1 убрана гонка освобождения TcpListener(0) за счёт ретрая привязки свободного порта.
- TDD: Все новые кейсы покрыты в project-forecast-regressions.ps1, project-viewer-regressions.ps1 и project-cbr-fx-regressions.ps1.

## Поведение на стенде

- DF-25. DORA и вложенная governance-сводка используют события с известным временем в закрытом интервале от asOf минус WindowDays до asOf. Только булевы значения входят в знаменатель firstPassClean.
- DF-26. OAR, ревью и pass^k получают собственные n, число применимых событий, покрытие и статус. Правило остановки требует 15 наблюдений своей серии. Модель pass^k предполагает независимость исходов.
- DF-27. PERT сохраняет входные границы и моду и ограничивает квантили нормальной аппроксимации исходным интервалом.
- A30-P1-10. Парсер проверяет поля событий и интервалы покрытия. При отказе истории ответ периода сохраняет доступные события журнала решений.
- DF-29. В элементах summary/refresh поля snapshotAt и stale показывают время последнего успешного обновления проекта и признак деградации. При сбое отдельного источника сохраняются его доступные данные. При исключении из процедуры обновления сохраняется предыдущий снимок.
- TEST-02. Тестовые запуски Viewer повторяются до пяти раз при занятом порте. Сценарий Viewer намеренно пробует порт уже запущенного экземпляра.

## TaskPacket

- req_id: DF-25, DF-26, DF-27, DF-29, A30-P1-10, TEST-02
- risk_profile: Standard
- max_steps: 40
- max_retries: 2
- max_rework: 2
- wall_clock_min: 45
- autonomy_level: A2
- egress_mode: DENY
