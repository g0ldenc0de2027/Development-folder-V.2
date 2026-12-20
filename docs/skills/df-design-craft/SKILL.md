---
name: df-design-craft
description: Build, audit, critique, and polish premium UI/UX interfaces using DF Design Engine v3.0 MCP tools without AI slop. Use for any website, SaaS, desktop, or mobile UI task in Development Folder V.2 projects.
---

# DF Design Craft (Skill)

Use this skill whenever designing, generating, reviewing, or refactoring user interfaces in Development Folder V.2 projects.

## Mandatory Pre-Flight Sequence (via `df-studio` MCP)

1. **`design_catalog_search`** — locate the closest domain archetype and playbook offline.
2. **`design_synthesize`** — generate up to 3 contrasting `design.dna.v1` concepts checked against studio portfolio fingerprints (`max_similarity < 0.35` for `bespoke`).
3. **`design_compile_tokens_preview`** — verify bespoke `OKLCH` + `WCAG 2.2 AA` (unrounded) + `APCA Lc` tokens compile cleanly before writing component styles.
4. **`design_registry_list` & `design_registry_get`** — pick only registered components/particles (`stable` or `candidate`) and fetch their copyable source templates, FSM helpers, and `df-stroke-24` icon sprites. In CLI, install directly into a project via `df design add -Component <id> [-DryRun] [-Force]`. Never invent ad-hoc `CustomButton` or `Modal2` bypasses.
5. **`design_validate_uispec`** — run the 7-pass AST validator on the screen spec (`nav_depth <= 3`, `card_nesting_depth <= 2`, `primary_cta_count <= 1`, mandatory data states, RTL `ar`, DNA lock).
6. **`design_audit`** — run Anti-Slop Linter v2 (`DS-SLOP-01..35` + independent 8-axis rubric) & T0 token integrity check before completing the task (`0` blockers required). Use `df design fix [-DryRun]` for safe deterministic CSS codemods, `df design visual-gate` for `design.evidence.v1` receipts (honest `NOT_COVERED` when Playwright absent), `df design import-variables` for fail-closed DTCG imports, and `df design study` for offline clean-room snapshot DNA analysis.

## Craft Verbs Lifecycle

- **`shape`** — define IA, `Design Brief`, 15 UI states, and 2–3 contrasting G4 concepts.
- **`build`** — implement screens strictly using semantic/component tokens (`var(--df-*)`), logical CSS properties (`inline/start/end`), `<bdi>` isolation, and registered FSM behaviors.
- **`critique`** — evaluate using `observation -> impact -> evidence -> action` without praising generic layouts.
- **`audit`** — execute `design_audit`, check keyboard focus traversal, `prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast: more`, `forced-colors`, and 10 locales including `ar` RTL and `de +35%`.
- **`polish`** — tighten visual rhythm, typography (`tabular-nums`), alignment, spacing on the 4px grid, and micro-interactions.
- **`distill`** — remove decorative clutter, redundant badges, nested borders, and hype copywriting (`<= 28` char verb+object CTAs).
- **`redesign`** — preserve working user journeys and data contracts while migrating visuals onto locked `Design DNA` tokens.

## Hard Guardrails

- Zero raw hex/rgb/hsl colors or `--df-p-*` / `--df-primitive-*` refs in product UI code.
- Zero emoji icons, purple/neon default gradients, Lorem Ipsum, or fake vanity metrics.
- Zero external font CDN or cloud Figma MCP on `strict-local-only` projects (`CTRL-02`; use self-hosted Penpot MCP).
- **2-attempt circuit breaker (`CTRL-04`):** max 2 automated remediation loops per UI defect before escalating to owner / independent reviewer.

## Proactive Craft & Modernization Advisor

- During every design or engineering milestone, actively scan for high-impact upgrades along 5 axes: UI/UX Craft, Architecture/DX, Performance/Bundle, Reliability/Security, and Product Polish.
- Surface at most 1–2 concrete recommendations per milestone (Finding -> Impact -> Cost/Risk) with explicit **Yes / Defer / No** choices before modifying anything outside approved task scope.
