---
name: add-persona
description: Add or extend a persona scenario (packages/engine/test/personas) — a realistic French freelancer and what the app must conclude about them. Use when a new rule, alert, warning or optimizer option is added, when a bug in the advice is found, or when the user describes a freelancer situation the app should handle.
---

# Add a persona

Personas are the specification of the decision help. Read
`packages/engine/test/persona-schema.ts` for the format and two existing files for the tone.

## 1. Start from the decision, not the numbers

Write down, in French, the one decision or attention point this persona pins
(`decision`), and the situation as the freelancer would describe it (`story`). Reuse an existing
persona when only the expectation is new.

## 2. Inputs

Euros everywhere in the file (TJM, frais mensuels, RFR, `autresRevenusImposables`,
`capitalEtComptesCourants`). The first timeline patch lists only what differs from
`DEFAULT_SETTINGS`. Use a `jours` array when the timing matters (threshold crossed mid-year,
activity starting in March). Add a `cockpit` block only for alerts (ledger, deadlines, balance).

## 3. Expectations — from domain knowledge

- **Relations** (`net.eurl_ir > net.micro_bnc`), **warnings**, **alerts**, **optimizer**
  (`better`, `not_better`, `best`): write what French rules and good advice require. Never copy
  what the engine currently returns — that would make the persona useless as a check.
- **Amounts**: do not type them. Run `pnpm personas:update` to record `snapshot` values.
- **Never write `"level": "verified"`**: only the maintainer does, after checking the official
  simulators (the pre-edit hook blocks it). Print `pnpm personas:checklist <id>` for them.
- Advice the app does not give yet → `pending` (shows as todo; it is the backlog). A wrong
  current behaviour → `pending` entry starting with `BUG:` and the expected behaviour, and tell
  the user: fixing it changes the engine's advice and is their decision.

## 4. Run

```sh
pnpm vitest run packages/engine/test/personas.test.ts
```

A failing relation, warning or alert is a finding about the engine: report it with the numbers
(the assertion message has them) instead of weakening the expectation.
