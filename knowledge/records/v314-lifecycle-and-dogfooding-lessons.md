# Уроки Studio OS V3.14: SDD, оркестрация P1-P12, Clean-Room сдачи и пилот

- **Идентификатор:** v314-lifecycle-and-dogfooding-lessons
- **Тип:** reference
- **Статус:** accepted
- **Дата:** 2026-12-04
- **Источник:** внедрение `1.0.0-v3.14` и сквозной пилот

## 1. Архитектурный итог цикла `1.0.0-v3.14`

Переход к полной автоматизации от устного ТЗ до приёмки опирается на 4 детерминированных слоя:
1. **Минимум ручного участия (3 гейта человека):** владелец принимает решения только на `G4` (утверждение спецификации `SPEC_READY`), `Merge` (вливание в `main` после проверок) и `G6` (финальная приёмка `UAT -> HANDED_OVER`). Все остальные проверки вынесены в движки `SpecEngine.psm1`, `StudioWorkflow.psm1` и `ProjectHandover.psm1`.
2. **Конвейер `P1-P12` и безопасность OWASP `ASI01-ASI10`:** разделение ролей `Planner -> Generator -> Evaluator`, строгие границы `TaskPacket` (`allowed_paths` / `denied_paths`, лимиты шагов/повторов/бюджета), fail-closed блок публичных облачных ИИ на проектах `strict-local-only` (`CTRL-02`), античит тестов (`Test-Oracle`) и перекрёстная модель ревью.
3. **Фабрика и прогноз:** профили риска `Lite | Standard | Full` генерируют SDD-каркас, Gherkin `@ID` (>= 30% негативных/граничных сценариев), `OpenAPI 3.1` + `RFC 9457` ProblemDetails и Walking Skeleton CI; прогнозирование объединяет `PERT P50/P85/P95`, `RCF` и метрики `DORA-2025-2026+AI` (вкл. `deploymentReworkRatePct` и `verificationTaxRatio`).
4. **Clean-Room сдачи «Развернуть без нас»:** автогенерация `UAT-SCRIPT.md`, `ACCEPTANCE-ACT.md`, `RELEASE-NOTES.md`, развилка `CodeTransfer | SaaS`, `RETIRED-CHECKLIST.md`, встроенный `CycloneDX 1.5` SBOM, подпись `ECDSA P-256` и изолированная проверка архива на `ZipSlip`, секреты, исключённые файлы студии и `SHA-256` манифеста.

## 2. Практические инварианты, подтверждённые пилотной обкаткой

- **0-байтные файлы в PowerShell StrictMode:** функции приёма `[byte[]]$Bytes` для `SHA256::HashData` и сканера секретов обязаны иметь атрибут `[AllowEmptyCollection()]` (подтверждено в `StudioBackup.psm1` и `ProjectHandover.psm1` на `.gitkeep`/пустых файлах).
- **Исключение само-диффа `traceability.csv` в `SpecConverge`:** при фиксации реального `ev_sha` коммита кода отдельным коммитом `plan/traceability.csv` проверка `$evSha..HEAD` не должна считать сам `plan/traceability.csv` изменением спецификации (`SPEC_CHANGED_SINCE_EV`); реальным основанием для `STALE` остаётся изменение `spec/*` или неспековых файлов с кодом (`EV_SHA_DRIFT`).
- **Исключение `temp/` при бэкапе и сдачах:** каталоги `temp` и служебные кэши (`.git`, `.index`, `.worktrees`, `node_modules`, `.venv`, `.vs`) обязаны отсекаться на этапе сбора файлов, чтобы временные артефакты не превышали лимиты архиватора.
- **Профильные lockfile-ы на уровне `C3`:** `df new` намеренно не выполняет сетевой `npm install` при генерации шаблона; генерация `package-lock.json` на этапе реализации переводит `df deps audit -Tier C3` в `pass` с нулём ошибок.
