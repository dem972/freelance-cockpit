---
name: rate-correction
description: Correct or add a French tax/social rate or threshold in packages/engine/rates/<year>.json (Urssaf contribution rate, Acre, CFP, VFL, TVA thresholds, micro ceiling, income-tax barème…). Use when the user reports a wrong or outdated rate, a "Rate correction" issue is opened, or the rates watch proposes a change.
---

# Rate correction

A rate is only as good as its source. This workflow never takes a value from memory.

## 1. Collect the evidence (stop if any piece is missing)

- **Rate key** (e.g. `micro.cotisations.bnc.regime_general`) — find it in
  `packages/engine/rates/<year>.json`; for a new rate, propose a dotted lower-snake key that fits
  the existing families.
- **Official URL** on urssaf.fr, autoentrepreneur.urssaf.fr, service-public.gouv.fr,
  impots.gouv.fr, legifrance.gouv.fr or bofip.impots.gouv.fr. Anything else is refused.
- **Exact quote** from that page containing the number, and the **date it was checked**.

If the user gave a URL but no quote, you may fetch the page and look for the passage; show the
quote you found and ask the user to confirm it before editing. If the page is unreachable
(urssaf.fr often blocks non-browser clients), ask the user to paste the passage.

## 2. Edit the rate

- `value`: a fraction for `unit: "rate"` (25,6 % → `0.256`), whole euros for `"eur"`, ISO date
  for `"date"`.
- `verified_on`: the date the quote was checked (the pre-edit hook rejects a changed value with
  an unchanged date).
- `note`: what the value is and where on the page it comes from, in French, like the others.
- Two official sources disagree → keep the most authoritative value, set `"flag": "conflict"`
  and name both sources and values in the note. Never hide a disagreement.

## 3. Measure the impact, don't hide it

```sh
pnpm vitest run packages/engine          # rates-sources, oracle (Urssaf rules), personas
```

- Oracle failing → the rate and modele-social disagree beyond tolerance: report both numbers.
  Never touch tolerances (hook-protected).
- Persona `snapshot` failing → expected when a rate changes: run `pnpm personas:update`, then
  show the user the before/after nets per persona (`git diff packages/engine/test/personas`).
- Persona `verified` failing → stop and report: either the new rate or the maintainer's
  verification is wrong, and only the maintainer can tell.

## 4. Hand over

Summarise for the PR: key, old → new value, URL, quote, date checked, impacted personas and their
net change. The PR template's "Rates touched" box must be checkable. Commits are signed off
(`git commit -s`) and left to the maintainer when GPG signing is unavailable.
