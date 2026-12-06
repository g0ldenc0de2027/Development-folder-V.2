# T-266 — Контур обратной связи в Эталон (df template) и релиз 1.0.0-v3.20

Статус: done

## Цель

Создать полноценную систему записи, санитарного контроля и гибридной передачи инженерных наработок и улучшений самой папки разработки из любых скопированных проектов на других дисках/ПК обратно в Эталон (`df template clone|stamp|diff|capture|push|export|inbox`), интегрировать авто-штамп `.df-template-origin.json` в `df new`, добавить диагностику `templateFeedback` в `df doctor` и выпустить релизный срез `1.0.0-v3.20`.

## Зона файлов

- `CHANGELOG.md`
- `README.md`
- `config/capability-map.json`
- `config/template-feedback.json`
- `control-center/src/modules/queue-workbenches.mjs`
- `docs/handoff.md`
- `docs/rules-coverage.md`
- `docs/studio-v3-guide.en.md`
- `docs/studio-v3-guide.ru.md`
- `scripts/df.ps1`
- `scripts/lib/DfMcp.psm1`
- `scripts/lib/ProjectFactory.psm1`
- `scripts/lib/TemplateFeedback.psm1`
- `scripts/quality-gate.ps1`
- `spec/template-feedback.md`
- `spec/СОСТОЯНИЕ.md`
- `spec/ТЗ.md`
- `tasks/INDEX.md`
- `tasks/T-266-template-feedback-loop.md`
- `tests/df-cli-regressions.ps1`
- `tests/df-docs-and-gc-regressions.ps1`
- `tests/df-template-feedback-regressions.ps1`
- `tests/quality-gate-regressions.ps1`

## Приёмка

- `tests/df-template-feedback-regressions.ps1` подтверждает сквозной цикл `clone`, `stamp`, `diff`, fail-closed санитайзер (секреты, пути хоста, личные email, код вне управляемого слоя, UNC, zip-slip), `capture -IncludePatch`, `push`, `export`/`inbox import`, `inbox list|show|validate|accept|reject`, авто-штамп в `df new` и блок `templateFeedback` в `df doctor`.
- `tests/quality-gate-regressions.ps1`, `tests/df-cli-regressions.ps1`, `tests/df-docs-and-gc-regressions.ps1`, `tests/df-factory-regressions.ps1` и полный `scripts/quality-gate.ps1` (`31` параллельный сьют + `actionlint` + `gitleaks`) пройдены с `QUALITY-GATE=PASS`.
- Версия `1.0.0-v3.20` и `17` CLI-команд синхронизированы в коде, конфигах, спецификациях, документации и тестах; `df doctor -Release -Json` возвращает `status: pass`.
