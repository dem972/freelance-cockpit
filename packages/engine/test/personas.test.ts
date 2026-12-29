// Persona scenarios (test/personas/*.json): what the app must conclude for realistic freelancers.
// See persona-schema.ts for the format and the meaning of "verified" vs "snapshot".
//
//   pnpm vitest run packages/engine/test/personas.test.ts   check
//   pnpm personas:update                                     refresh snapshots (never "verified")
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_SETTINGS,
  type Cents,
  type Projection,
  type Settings,
  type SettingsTimeline,
  type Statut,
} from "@fc/shared";
import { describe, expect, it } from "vitest";
import { computeAlerts } from "../src/alerts.js";
import { balanceFromLedger, computeCockpit, computePlan } from "../src/cockpit.js";
import { optimize } from "../src/optimize.js";
import { monthsFromTjm } from "../src/simulate.js";
import { compareStatuts } from "../src/societe.js";
import type { Breakdown, YearInput } from "../src/types.js";
import {
  Persona,
  PersonaSettings,
  RELATION,
  type Expected,
  type Metric,
} from "./persona-schema.js";

const DIR = join(import.meta.dirname, "personas");
const UPDATE = process.env.PERSONAS_UPDATE === "1";
const cents = (euros: number) => Math.round(euros * 100) as Cents;
const euros = (c: number) => c / 100;

/** Settings amounts are cents in the engine, euros in the persona files. */
const CENTS_SETTINGS = ["autresRevenusImposables", "capitalEtComptesCourants"] as const;
function settingsFromEuros(s: PersonaSettings): Partial<Settings> {
  // Drop undefined keys (exactOptionalPropertyTypes) and convert euro amounts to cents.
  const out = Object.fromEntries(
    Object.entries(s).filter(([, v]) => v !== undefined),
  ) as Partial<Settings>;
  for (const k of CENTS_SETTINGS) {
    const v = s[k];
    if (v !== undefined) out[k] = cents(v);
  }
  return out;
}

function yearInput(p: Persona, overrides: Partial<Persona["input"]> = {}): YearInput {
  const i = { ...p.input, ...overrides };
  const [first, ...rest] = i.timeline;
  if (first === undefined) throw new Error(`${p.id}: empty timeline`);
  const timeline: SettingsTimeline = [
    {
      validFrom: first.validFrom,
      settings: { ...DEFAULT_SETTINGS, ...settingsFromEuros(first.settings) },
    },
    ...rest.map((x) => ({ validFrom: x.validFrom, settings: settingsFromEuros(x.settings) })),
  ];
  return {
    year: p.year,
    months: monthsFromTjm({
      tjm: cents(i.tjm),
      joursParMois: i.jours,
      fraisProMensuels: cents(i.fraisMensuels),
    }),
    timeline,
    rfrNMoins2: i.rfrNMoins2 === undefined ? undefined : cents(i.rfrNMoins2),
  };
}

function byStatut(input: YearInput): Map<Statut, Breakdown> {
  return new Map(compareStatuts(input).map((b) => [b.statut, b]));
}

const metric = (b: Breakdown, m: Metric) => euros(b[m]);

function relationHolds(rel: string, results: Map<Statut, Breakdown>): [boolean, string] {
  const m = RELATION.exec(rel);
  if (m === null) throw new Error(`bad relation ${rel}`);
  const [, lm, ls, op, rm, rs, num] = m;
  const left = results.get(ls as Statut);
  if (left === undefined) throw new Error(`unknown statut in ${rel}`);
  const a = metric(left, lm as Metric);
  let b: number;
  if (num !== undefined) b = Number(num);
  else {
    const right = results.get(rs as Statut);
    if (right === undefined) throw new Error(`unknown statut in ${rel}`);
    b = metric(right, rm as Metric);
  }
  const ok = { ">": a > b, "<": a < b, ">=": a >= b, "<=": a <= b, "==": a === b }[op as ">"];
  return [ok, `${rel}: ${String(a)} vs ${String(b)}`];
}

function cockpitAlerts(p: Persona): string[] {
  const c = p.cockpit;
  if (c === undefined) return [];
  const input = yearInput(p);
  const transactions = c.transactions.map((t) => ({
    id: t.id,
    date: t.date,
    amount: cents(t.amount),
    kind: t.kind,
    vatAmount: cents(t.vat),
  }));
  const projection: Projection | null = c.projection
    ? {
        year: p.year,
        tjm: cents(p.input.tjm),
        joursParMois:
          typeof p.input.jours === "number" ? Array<number>(12).fill(p.input.jours) : p.input.jours,
        fraisMensuels: cents(p.input.fraisMensuels),
        conges: [],
        joursDepuisCalendrier: false,
      }
    : null;
  const computed = computeCockpit({
    year: p.year,
    asOf: c.asOf,
    transactions,
    projection,
    timeline: input.timeline,
  });
  const alerts = computeAlerts({
    year: p.year,
    asOf: c.asOf,
    balance: balanceFromLedger(
      { date: `${String(p.year - 1)}-12-31`, amount: cents(c.openingBalance) },
      transactions,
      computed.provisions,
    ),
    coverage: { ratio: null, next: null },
    realised: computed.realised,
    projected: computed.projected,
    plan: computePlan(p.year, projection, input.timeline),
    deadlines: c.deadlines.map((d) => ({ ...d, amountDue: cents(d.amountDue) })),
  });
  return alerts.map((a) => a.key);
}

it("persona settings are written in euros, cents included", () => {
  const s = PersonaSettings.parse({ capitalEtComptesCourants: 1000.5 });
  expect(settingsFromEuros(s)).toEqual({ capitalEtComptesCourants: 100_050 });
});

const matches = (key: string, pattern: string) =>
  pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern;

const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));

describe.each(files)("persona %s", (file) => {
  const raw: unknown = JSON.parse(readFileSync(join(DIR, file), "utf8"));
  const p = Persona.parse(raw);
  const input = yearInput(p);
  const results = byStatut(input);

  it("file name matches id", () => {
    expect(file).toBe(`${p.id}.json`);
  });

  // --- expected amounts -------------------------------------------------------------
  for (const m of ["net", "cotisations", "impot"] as const) {
    // When refreshing, the old snapshots are about to be replaced; verified values still count.
    const entries = (Object.entries(p.expect[m]) as [Statut, Expected][]).filter(
      ([, e]) => !(UPDATE && e.level === "snapshot"),
    );
    it.each(entries)(`${m} %s`, (statut, e) => {
      const b = results.get(statut);
      expect(b, `no result for ${statut}`).toBeDefined();
      const actual = metric(b as Breakdown, m);
      const gap = Math.abs(actual - e.value);
      const what = e.level === "verified" ? `verified on ${e.reference}` : "snapshot (not a truth)";
      expect(
        gap,
        `${m}.${statut} = ${String(actual)} €, expected ${String(e.value)} € ± ${String(e.tolerance)} (${what})`,
      ).toBeLessThanOrEqual(e.tolerance);
    });
  }

  it.each(p.expect.relations)("relation %s", (rel) => {
    const [ok, detail] = relationHolds(rel, results);
    expect(ok, detail).toBe(true);
  });

  const warnings = Object.entries(p.expect.warnings) as [
    Statut,
    { present: string[]; absent: string[] },
  ][];
  it.each(warnings)("warnings %s", (statut, w) => {
    const codes = (results.get(statut)?.warnings ?? []).map((x) => x.code as string);
    for (const c of w.present) expect(codes, `${statut} should warn ${c}`).toContain(c);
    for (const c of w.absent) expect(codes, `${statut} should not warn ${c}`).not.toContain(c);
  });

  const alerts = p.expect.alerts;
  if (alerts !== undefined) {
    it("alerts", () => {
      const keys = cockpitAlerts(p);
      for (const a of alerts.present)
        expect(
          keys.some((k) => matches(k, a)),
          `alert ${a} in [${keys.join(", ")}]`,
        ).toBe(true);
      for (const a of alerts.absent)
        expect(
          keys.some((k) => matches(k, a)),
          `no alert ${a} in [${keys.join(", ")}]`,
        ).toBe(false);
      if (alerts.first !== undefined)
        expect(matches(keys[0] ?? "", alerts.first), `first alert of [${keys.join(", ")}]`).toBe(
          true,
        );
    });
  }

  const opt = p.expect.optimizer;
  if (opt !== undefined) {
    it("optimizer", () => {
      const result = optimize(input);
      const better = result.options.filter((o) => o.gain > 0).map((o) => o.id);
      for (const id of opt.better)
        expect(better, `${id} should improve on the baseline`).toContain(id);
      for (const id of opt.not_better)
        expect(better, `${id} should not be offered as better`).not.toContain(id);
      if (opt.best !== undefined) expect(better[0] ?? "actuel").toBe(opt.best);
    });
  }

  for (const todo of p.expect.pending) it.todo(`pending: ${todo}`);

  // --- invariants every persona must satisfy (no hand-checked value needed) -----------
  describe("invariants", () => {
    it.each([...results.values()])("$statut: amounts are integer cents and add up", (b) => {
      for (const v of [b.ca, b.fraisPro, b.cotisations, b.cfp, b.impot, b.net])
        expect(Number.isInteger(v)).toBe(true);
      expect(b.net).toBe(b.ca - b.fraisPro - b.cotisations - b.cfp - b.impot);
      const sum = (k: "cotisations" | "cfp" | "ca") => b.months.reduce((a, x) => a + x[k], 0);
      expect(sum("ca")).toBe(b.ca);
      expect(Math.abs(sum("cotisations") - b.cotisations)).toBeLessThanOrEqual(12);
    });

    it.each([...results.values()])("$statut: lists the sourced rates it used", (b) => {
      expect(b.rates.length).toBeGreaterThan(0);
    });

    let higher: Map<Statut, Breakdown> | undefined; // computed once for all statuts
    it.each([...results.values()])("$statut: billing more never lowers the net", (b) => {
      higher ??= byStatut(yearInput(p, { tjm: p.input.tjm + 50 }));
      const more = higher.get(b.statut);
      expect(more).toBeDefined();
      expect((more as Breakdown).net).toBeGreaterThanOrEqual(b.net);
    });

    it("micro: expenses change the net, never the contributions or the tax", () => {
      const micro = results.get("micro_bnc");
      const other = byStatut(yearInput(p, { fraisMensuels: p.input.fraisMensuels + 500 })).get(
        "micro_bnc",
      );
      expect(other?.cotisations).toBe(micro?.cotisations);
      expect(other?.impot).toBe(micro?.impot);
      expect(other?.cfp).toBe(micro?.cfp);
    });

    it.each([...results.values()].filter((b) => b.netRange !== undefined))(
      "$statut: the net sits inside its range",
      (b) => {
        const range = b.netRange as { min: number; max: number };
        expect(range.min).toBeLessThanOrEqual(b.net);
        expect(b.net).toBeLessThanOrEqual(range.max);
      },
    );

    const acreStart = p.input.timeline[0]?.settings.acreDebutActivite;
    if (typeof acreStart === "string") {
      it("Acre lowers the micro contributions", () => {
        const [first, ...rest] = p.input.timeline;
        const without = byStatut(
          yearInput(p, {
            timeline: [
              {
                validFrom: first?.validFrom ?? "2026-01-01",
                settings: { ...first?.settings, acreDebutActivite: null },
              },
              ...rest,
            ],
          }),
        ).get("micro_bnc");
        const withAcre = results.get("micro_bnc");
        expect(withAcre?.acre, "the result explains the Acre (end date, savings)").toBeDefined();
        expect((withAcre?.cotisations ?? 0) < (without?.cotisations ?? 0)).toBe(true);
      });
    }
  });

  // --- snapshot refresh (PERSONAS_UPDATE=1): only "snapshot" entries, never "verified" ----
  if (UPDATE) {
    it("refresh snapshots", () => {
      const json = raw as { expect: Record<string, Record<string, Expected> | undefined> };
      json.expect.net ??= {};
      for (const [statut, b] of results) {
        for (const m of ["net", "cotisations", "impot"] as const) {
          const bucket = json.expect[m];
          if (bucket === undefined) continue;
          const cur = bucket[statut];
          if (cur?.level === "verified") continue;
          if (m !== "net" && cur === undefined) continue;
          bucket[statut] = {
            level: "snapshot",
            value: metric(b, m),
            tolerance: cur?.tolerance ?? 1,
          };
        }
      }
      writeFileSync(join(DIR, file), `${JSON.stringify(json, null, 2)}\n`);
    });
  }
});
