// Traceability rules of CONTRIBUTING.md, checked on every rate table: each value comes from an
// official source, carries the date it was checked and a note, and has a plausible magnitude.
// Staleness (verified_on too old) depends on today's date, so it is a CI warning instead:
// scripts/harness/rates-staleness.mjs.
import { describe, expect, it } from "vitest";
import { AVAILABLE_YEARS, Rates, getRateTable } from "./rates.js";

/** Official sources accepted by CONTRIBUTING.md (subdomains included). */
const OFFICIAL_DOMAINS = [
  "urssaf.fr",
  "service-public.gouv.fr",
  "impots.gouv.fr",
  "legifrance.gouv.fr",
] as const;

const official = (url: string) => {
  const hostname = /^https:\/\/([^/:?#]+)/.exec(url)?.[1];
  if (hostname === undefined) return false;
  return OFFICIAL_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
};

describe.each(AVAILABLE_YEARS)("rates/%i.json", (year) => {
  const table = getRateTable(year);
  const entries = Object.entries(table.rates);

  it("declares the year it is named after", () => {
    expect(table.year).toBe(year);
  });

  it.each(entries)("%s: official https source", (_, r) => {
    expect(official(r.source_url), r.source_url).toBe(true);
  });

  it.each(entries)("%s: verified on a real date, close to the tax year", (_, r) => {
    expect(Number.isNaN(Date.parse(r.verified_on))).toBe(false);
    const checkedYear = Number(r.verified_on.slice(0, 4));
    expect(checkedYear).toBeGreaterThanOrEqual(year - 1);
    expect(checkedYear).toBeLessThanOrEqual(year + 1);
  });

  it.each(entries)("%s: key is dotted lower snake case", (key) => {
    expect(key).toMatch(/^[a-z0-9_]+(\.[a-z0-9_]+)+$/);
  });

  it.each(entries)("%s: plausible magnitude for its unit", (_, r) => {
    if (r.unit === "rate") {
      // A fraction: 0.256 for 25,6 %. A value ≥ 1 is almost always a percent typed as-is.
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(r.value).toBeLessThan(1);
    } else if (r.unit === "eur") {
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(r.value) || Number.isInteger(r.value * 100)).toBe(true);
    }
  });

  it.each(entries.filter(([, r]) => r.flag === "conflict"))(
    "%s: a conflict explains which sources disagree",
    (_, r) => {
      expect(r.note.length).toBeGreaterThan(40);
    },
  );

  it("passes flags through to the rates a result lists (shown in the UI)", () => {
    const flagged = entries.find(([, r]) => r.flag !== undefined);
    if (flagged === undefined) return;
    const [key, entry] = flagged;
    const rates = new Rates(year);
    if (entry.unit === "rate") rates.rate(key);
    else if (entry.unit === "eur") rates.cents(key);
    else rates.date(key);
    expect(rates.usedRates()[0]?.flag).toBe(entry.flag);
  });
});
