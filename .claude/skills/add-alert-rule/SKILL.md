---
name: add-alert-rule
description: Add or change a deterministic cockpit alert or attention point (packages/engine/src/alerts.ts) — e.g. VAT threshold, micro ceiling, Acre ending, low coverage, expenses vs allowance. Use when the user wants the app to warn about a situation or give an attention point on charges, expenses, cash or statut.
---

# Add an alert rule

Alerts are plain comparisons on `CockpitData`: no AI, testable, reproducible.

## Rules of the house

- **Stable key** that changes when the situation gets worse (dismissed alerts come back), e.g.
  `coverage-low-${Math.round(available / 10_000)}`; include the year or the deadline id.
- **Severity**: `critical` = money at risk now (balance below provisions, overdue deadline);
  `warning` = act soon; `info` = good to know. Keep the existing order: critical first.
- **Message in French**, tutoiement like the others, with the amounts formatted by the
  helpers in `alerts.ts` and the date when relevant. Say what to do, not only what is wrong.
- **Route**: the screen where the user acts (`/cockpit`, `/saisie`, `/reglages`, `/simulateur`).
- **Thresholds**: a legal value (seuil, plafond, taux) comes from the rates table through the
  engine result (`warnings`, `rates`), never a literal. An app threshold (days before a deadline,
  ratio behind plan) goes in `AlertOptions` with a default and an inline lint reason.
- If the rule depends on the engine's computation (e.g. a new warning code), add the
  `WarningCode` in `types.ts` and emit it from the engine with its French message.

## Tests

1. Unit tests in `packages/engine/src/alerts.test.ts` with the `data()` helper: fires, does
   not fire just below the threshold, key changes when it gets worse.
2. A persona (skill `add-persona`) whose `expect.alerts.present` contains the new key — or move
   the matching `pending` entry of an existing persona into a real expectation.
3. `pnpm vitest run packages/engine` and, if the web app shows it differently, `@fc/web`.
