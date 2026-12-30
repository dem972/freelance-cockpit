---
name: new-tax-year
description: Prepare the engine for a new tax year (e.g. 2027) — new rates/<year>.json, loi de finances barème, modele-social upgrade, personas and oracle. Use when the user asks to add or roll over to the next year, or when the rates staleness check reports the whole table as old.
---

# New tax year

Goal: a `rates/<year>.json` where every value is either re-verified on an official source or
visibly flagged — never a silent copy of last year.

## 1. Inventory

```sh
pnpm rates:staleness --today <first day of the new year>
```

List the keys and their sources. Group them by page (`source_url`): one page often confirms
several values.

## 2. Create the table

- Copy `packages/engine/rates/<previous>.json` to `<year>.json`, set `"year"`.
- Mark **every** entry `"flag": "unverified"` and keep its old `verified_on`: the UI then shows
  "non vérifié" next to each value until it is confirmed.
- Until the file is registered, `getRateTable(<year>)` serves the previous table marked
  `provisional` and the UI shows a banner: register the new one only when its values are ready.
  The API then recomputes the stored provisions of the year at its next start.
- Register the year in `packages/engine/src/rates.ts` (`tables`).
- For each value confirmed with the user (or on a page they validated), apply the
  `rate-correction` skill: new value/date/note, remove the flag.

## 3. Income tax barème

The barème for revenus N is voted in the loi de finances N+1. Until it is published, the engine
keeps the previous barème and warns (`estimation_bareme`): keep that warning and its note
accurate for the new year.

## 4. modele-social (EURL, SASU, portage, oracle)

A new year usually needs a newer `modele-social`. Check its publication date (dependencies must be
older than two weeks), update the pin in `packages/engine/package.json`, `MODELE_SOCIAL_VERSION`
in `societe.ts` and `ORACLE_VERSION`/the situation date in `test/oracle.ts`. Justify the bump in
one line in the commit.

## 5. Personas and oracle

- Personas pin `"year": 2026`; add new-year copies only for the personas whose decision changes,
  with `snapshot` values (`pnpm personas:update`), and print `pnpm personas:checklist` for the
  maintainer to verify.
- Run all engine tests. Report every oracle gap with its size; never widen a tolerance.

## 6. Hand over

A summary table: key · old value · new value · status (verified / still flagged) · source.
Values still flagged are the maintainer's to-do list.
