# T-225 — Risk-Weighted PERT/RCF Forecast, DORA-2025/2026+AI Metrics & Viewer Customer Dashboard

Статус: in_progress

## Зона файлов

- `tasks/T-225-dora-forecast-and-viewer-dashboard.md`
- `scripts/lib/ProjectForecast.psm1`
- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tests/project-forecast-regressions.ps1`
- `tests/project-viewer-regressions.ps1`
- `tests/project-viewer-ui-regressions.ps1`

## TaskPacket

- **req_id:** FR-225
- **mode:** pair
- **denied_paths:** `rules/RULES.md`, `rules/COVERAGE.md`, `rules/policy-lock.json`, `scripts/quality-gate.ps1`, `specification-system/tz_state.md`
- **max_steps:** 60
- **max_retries:** 2
- **budget_usd:** 5.0
- **generator_model:** planner-gen-v1
- **evaluator_model:** independent-eval-v1
- **skip_style:** true
- **stop_conditions:** stop_on_retry_cap, stop_on_locked_file, stop_on_oracle_fail

## Приёмка

- В `scripts/lib/ProjectForecast.psm1` добавлены и экспортированы `Get-ProjectRiskWeightedEstimate` (оценка объём×риск×неопределённость + буфер + PERT P50/P85/P95 + RCF) и `Get-ProjectDoraAiMetrics` (5 метрик DORA-2025/2026 вкл. `deploymentReworkRatePct` и AI-сигналы `verificationTaxRatio`, `oversizedPrCount`, `aiFirstPassCleanPct`).
- В `scripts/project-viewer.ps1` (`GET /studio`) добавлен блок `automation` (12 сценариев `P1–P12`, 8 контролей `ASI01–ASI10`, 3 человеческих гейта `G4/Merge/G6`, `doraFramework`, `customerDashboard`).
- В `scripts/project-viewer.html` удалены оба дублирующих блока `renderStudioPanel`, выведены метрики клиентского/автоматизационного дашборда (чистый DOM без `.innerHTML`) и добавлены 4 локализованных ключа по всем 10 языкам (78 × 10 = 780 строк).
- Расширены `tests/project-forecast-regressions.ps1`, `tests/project-viewer-regressions.ps1` и `tests/project-viewer-ui-regressions.ps1`; пройдены все наборы и `df doctor -Release`.
