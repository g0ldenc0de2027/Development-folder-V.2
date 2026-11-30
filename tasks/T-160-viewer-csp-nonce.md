# T-160 — Nonce-CSP для проектного viewer

Статус: in_progress
Источник: LOW-07.

## Зона файлов

- `scripts/project-viewer.ps1`
- `scripts/project-viewer.html`
- `tasks/T-160-viewer-csp-nonce.md`
- `tests/project-viewer-regressions.ps1`

## Приёмка

- Каждый HTTP-ответ получает криптографический 16-байтовый nonce, отображаемый как 32 uppercase hex-символа.
- CSP не содержит `unsafe-inline`; `script-src` и `style-src` используют nonce текущего ответа.
- HTML использует тот же nonce в атрибутах `<style>` и `<script>`; placeholder не попадает в ответ.
- Повторные запросы получают разные nonce, заголовок и HTML остаются согласованными.
- Автоматическая переменная `$args` не переприсваивается; параметры периода передаются через `$periodArgs`.
- Существующие T-139 гарантии жизненного цикла HTTP listener сохраняются.
