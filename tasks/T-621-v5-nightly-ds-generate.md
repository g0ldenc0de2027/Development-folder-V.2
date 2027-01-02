# T-621 — Run ds:generate Before control-center verify in v5-nightly (Lane 2)

Статус: done

## Зона файлов

- `.github/workflows/v5-nightly.yml`
- `tasks/INDEX.md`
- `tasks/T-621-v5-nightly-ds-generate.md`

## TaskPacket

- **req_id:** V5-3, Lane-2-CI
- **mode:** solo
- **max_steps:** 20
- **max_retries:** 2
- **budget_usd:** 0.5
- **generator_model:** gemini-helium-high
- **evaluator_model:** none
- **skip_style:** true

## Приёмка

- `v5-nightly.yml` runs `npm --prefix control-center run ds:generate` before `npm --prefix control-center run verify`, eliminating clean-checkout `ds:check` drift on `windows-2025` and turning Lane 2 (`v5-nightly.yml`) green on `main`.
