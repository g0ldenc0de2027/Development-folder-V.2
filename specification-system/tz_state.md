# Specification state

Требования продукта — [ТЗ](../spec/ТЗ.md).
Действующий статус и допуски к реализации — [состояние спецификации](../spec/СОСТОЯНИЕ.md).
Срезы T-004 и T-014 описаны ниже с исходными датами допуска. Актуальные допуски, включая T-031, T-032 и T-051, перечислены в связанном реестре. Ниже также приведены справочные ссылки на черновики.
Open decisions: supported operating systems; stack-profile inventory; portfolio knowledge workflow and agent identity/ACL; approval of the proposed project progress/ETA draft; release and backup policy.

## Допуск T-004 от 2026-11-15

По прямому поручению владельца READY только срез RULES и файловой локальной БЗ, описанный в spec/local-knowledge.md (LKB-001…008). Остальной продукт остаётся DRAFT / NOT READY. Автоматический рой, общий publisher, миграция V1 и внешние adapters в допуск не входят. Реализация среза прошла локальный gate и 44 KB-регрессии; точные CI/review свидетельства ведутся в PR #4; состояние задачи — tasks/T-004-rules-and-local-knowledge.md.

## Целевой контур локальной и портфельной памяти

Спецификация: spec/portfolio-kb-agent-workflow.md, версия 0.5.0.
Статус: DRAFT / NOT READY; архитектурный дизайн, не допуск к реализации.
Решено владельцем: local KB — только один проект; common KB — накопительная память всех проектов плюс прямые записи на любые темы; обе проверяются в начале содержательной работы; значимые findings сохраняются локально и рассматриваются для promotion.
Не решено: identity/ACL; отдельные права parser-run/review/release; допуск проектных сведений в remote Git/облако; storage/network matrix; file capabilities/performance; parser concurrency/backend; promotion approvals и backup RPO/RTO.
Следующий шаг: закрыть open decisions и пройти review READY перед кодом федерации, publisher, parsers или agent broker.

## Срез T-005 — проектирование прогресса и ETA

Исходные общие требования: spec/progress-requirements.md; статус целевого расширения всего V2 остаётся DRAFT / NOT READY до закрытия open decisions. При этом одобренные владельцем срезы первого выпуска панели прогресса, остатка, прогноза, стоимости и Worklog & Velocity (`T-103`, `T-104`, `T-117..T-128`, `T-155`, `T-167`) явно допущены к реализации и зафиксированы в [состоянии спецификации](../spec/СОСТОЯНИЕ.md). Очередь и дальнейшая интеграция — tasks/T-005-progress-requirements.md.

## T-014 admission (2026-11-17)

Owner-directed local KB improvement. READY for LKB-009 bounded JSON stdout responses from search/get and the corrective completion of existing LKB-001 exact RULES-package membership enforcement. Overall project remains DRAFT / NOT READY.
