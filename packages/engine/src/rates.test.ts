import { DEFAULT_SETTINGS, type Cents } from "@fc/shared";
import { describe, expect, it } from "vitest";
import { optimize, rateVersion } from "./cockpit.js";
import { monthsFromTjm } from "./simulate.js";
import { compareStatuts, computeSociete } from "./societe.js";
import { getRateTable } from "./rates.js";

describe("getRateTable", () => {
  it("loads and validates 2026", () => {
    expect(getRateTable(2026).year).toBe(2026);
  });

  it("throws for an unknown year", () => {
    expect(() => getRateTable(1999)).toThrow();
  });
});

describe("a year whose rates are not published yet", () => {
  const compare = (year: number) =>
    compareStatuts({
      year,
      months: monthsFromTjm({
        tjm: 50_000 as Cents,
        joursParMois: 15,
        fraisProMensuels: 0 as Cents,
      }),
      timeline: [{ validFrom: "2026-01-01", settings: DEFAULT_SETTINGS }],
    });
  const provisionalWarnings = (year: number) =>
    compare(year).map((b) => b.warnings.filter((w) => /calcul provisoire/.test(w.message)));

  it("uses the latest earlier table, marked provisional", () => {
    const table = getRateTable(2027);
    expect(table).toMatchObject({ provisional: true, sourceYear: 2026 });
    expect(table.rates).toEqual(getRateTable(2026).rates);
  });

  it("does not mark a published year, and still refuses a year before the first table", () => {
    expect(getRateTable(2026)).not.toMatchObject({ provisional: true });
    expect(() => getRateTable(2025)).toThrow();
  });

  it("every statut warns once that the result is provisional", () => {
    for (const warnings of provisionalWarnings(2027))
      expect(warnings.map((w) => w.message)).toEqual([
        "Taux 2027 non encore publiés : calcul provisoire avec les taux 2026.",
      ]);
    for (const warnings of provisionalWarnings(2026)) expect(warnings).toEqual([]);
  });

  it("the rate version says it is provisional, so publishing the year changes it", () => {
    expect(rateVersion(2027)).toMatch(/provisional/);
    expect(rateVersion(2026)).not.toMatch(/provisional/);
  });

  it("the optimizer says it once, in its disclaimer", () => {
    const run = (year: number) =>
      optimize({
        year,
        months: monthsFromTjm({
          tjm: 50_000 as Cents,
          joursParMois: 15,
          fraisProMensuels: 0 as Cents,
        }),
        timeline: [{ validFrom: "2026-01-01", settings: DEFAULT_SETTINGS }],
      });
    const result = run(2027);
    expect(result.disclaimer).toMatch(/^Taux 2027 non encore publiés/);
    expect(result.disclaimer).toContain(
      "barème 2026 (revenus 2025), provisoire pour les revenus 2027",
    );
    expect(result.options.flatMap((o) => o.warnings).join()).not.toMatch(/calcul provisoire/);
    expect(run(2026).disclaimer).not.toMatch(/non encore publiés/);
  });

  it("a company's Acre and creation-year proration follow the year, not modele-social's last one", () => {
    const run = (year: number, acreDebutActivite: string | null, statut: "eurl_ir" | "sasu") =>
      computeSociete(
        {
          year,
          months: monthsFromTjm({
            tjm: 50_000 as Cents,
            joursParMois: 6,
            fraisProMensuels: 0 as Cents,
          }),
          timeline: [
            {
              validFrom: "2026-01-01",
              settings: { ...DEFAULT_SETTINGS, statut, acreDebutActivite },
            },
          ],
        },
        statut,
      );
    for (const statut of ["eurl_ir", "sasu"] as const) {
      // Started on 1 January 2026: the 12 months are over, 2027 is a year without Acre.
      expect(run(2027, "2026-01-01", statut).acre).toBeUndefined();
      expect(run(2027, "2026-01-01", statut).net).toBe(run(2027, null, statut).net);
    }
    // Same creation date within the year, same rates: same contributions.
    expect(run(2027, "2027-03-01", "eurl_ir").cotisations).toBe(
      run(2026, "2026-03-01", "eurl_ir").cotisations,
    );
    // Two months of Acre left save less than the ten of the first year.
    const left = run(2027, "2026-03-01", "eurl_ir").acre?.economie ?? 0;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(run(2026, "2026-03-01", "eurl_ir").acre?.economie ?? 0);
  });

  it("the income tax note speaks about the year computed", () => {
    for (const b of compare(2027)) {
      const note = b.warnings.find((w) => w.code === "estimation_bareme")?.message;
      expect(note).toContain("provisoire pour les revenus 2027");
    }
  });
});
