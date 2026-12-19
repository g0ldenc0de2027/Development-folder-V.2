# Протокол живого пилота ADR-01 и Cross-IDE M1

> **Статус:** `DRAFT / READY FOR OWNER RUN` (`ADR-01`: `CALIBRATING`, `n=0/30`; `M1` автотесты: `PASS`, живые парные переключения: `0/6`).
> Синтетические прогоны **не засчитываются** в пороги продвижения `ADR-01` (`n >= 15` калибровка, `n >= 30` продвижение) и `M1` (`>= 6` парных переключений).

## 1. Подготовка и проверка забора готовности (`verify-v2-readiness`)

Перед началом пилота выполните read-only проверку:

```powershell
pwsh -NoProfile -File scripts/verify-v2-readiness.ps1 -Json
```

Ожидаемый честный вывод до накопления живых данных:
- `conformanceGate`: `"7-fixture-fail-closed"`
- `tokenCraftState`: `"honest-tristate"`
- `adr01.status`: `"CALIBRATING"`, `adr01.decision`: `"HOLD_CALIBRATING"`, `adr01.realSampleSize`: `0`, `adr01.autonomyEligible`: `false`

## 2. Протокол парного пилота Cross-IDE M1 (Codex ↔ AntiGravity)

Нормативная база: [spec/cross-ide-memory.md](../spec/cross-ide-memory.md).

- **Объём:** минимум **6 парных переключений** в чистые сеансы на сопоставимых задачах (чередовать порядок: `обычная передача → M1` и `M1 → обычная передача`).
- **Цели:**
  - Медиана `(t_ручное − t_M1) / t_ручное >= 30%`.
  - Потери обязательных ограничений, открытых вопросов, неизвестных и последнего проверенного статуса: **0**.
- **Ограничения:** без вставки секретов, без записи буфера самим DF, без `app.asar`/CDP/скрытых хуков. При `strict-local-only` внешний адресат обязан оставаться заблокированным.

### Автоматизированный журнал M1 (`scripts/m1-pilot-log.mjs`)

```powershell
node scripts/m1-pilot-log.mjs status
node scripts/m1-pilot-log.mjs record --order "manual->M1" --manual-sec 180 --m1-sec 90 --dropped 0 --note "real task"
```

### Шаблон обезличенного журнала M1

| Пара # | Порядок | `t_ручное` (сек) | `t_M1` (сек) | Выигрыш `(t_р−t_M1)/t_р` | Потери ограничений/статуса | Вердикт |
|---:|---|---:|---:|---:|---:|---|
| 1 | `manual -> M1` | — | — | — | — | `NOT_RUN` |
| 2 | `M1 -> manual` | — | — | — | — | `NOT_RUN` |
| 3 | `manual -> M1` | — | — | — | — | `NOT_RUN` |
| 4 | `M1 -> manual` | — | — | — | — | `NOT_RUN` |
| 5 | `manual -> M1` | — | — | — | — | `NOT_RUN` |
| 6 | `M1 -> manual` | — | — | — | — | `NOT_RUN` |

## 3. Протокол накопления живой выборки ADR-01 (`n=15` / `n=30`)

Инструменты: `orchestrator/src/eval/paired-context-eval.mjs` и `orchestrator/src/adapters/conformance-runner.mjs`.

1. На каждой реальной парной задаче (baseline vs context-pack) сохраняйте обезличенную метрику в локальный `liveEval.json` **вне Git-репозитория** через `scripts/record-adr01-eval.ps1`:

```powershell
pwsh -NoProfile -File scripts/record-adr01-eval.ps1 -Action record -TaskRef "TASK-001" -SubstrateScore 0.82 -TokenDeltaPct -24.5 -WallSecondsSaved 120 -Json
pwsh -NoProfile -File scripts/record-adr01-eval.ps1 -Action status -Json
```
2. Проверяйте порог продвижения строго без синтетических заглушек:

```powershell
pwsh -NoProfile -File scripts/verify-v2-readiness.ps1 -BaselinePath "$env:LOCALAPPDATA\DF-Studio\adr01-live-eval.json" -Json
```

3. Пороги:
   - `0 <= n < 15`: `CALIBRATING` / `HOLD_CALIBRATING` (`autonomyEligible: false`).
   - `15 <= n < 30`: промежуточная калибровка; продвижение запрещено.
   - `n >= 30` и `meanSubstrateScore >= 0.70`: допустим отдельный owner-review на снятие `DRAFT / NOT READY`.
