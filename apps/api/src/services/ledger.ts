import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { hasRates, settingsAt } from "@fc/engine";
import {
  computeCockpit,
  rateVersion,
  type CockpitComputation,
  type CockpitInput,
} from "@fc/engine/cockpit";
import {
  DEFAULT_SETTINGS,
  Projection,
  SettingsPatch,
  type Cents,
  type IsoDate,
  type SettingsTimeline,
} from "@fc/shared";
import type { Db } from "../db.js";
import { deadlines, projections, provisions, settingsPatches, transactions } from "../db/schema.js";

const MONTH_NAMES = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

export async function loadTimeline(db: Db): Promise<SettingsTimeline> {
  const rows = await db.select().from(settingsPatches).orderBy(settingsPatches.validFrom);
  if (rows.length === 0) return [{ validFrom: "2026-01-01", settings: DEFAULT_SETTINGS }];
  const timeline = rows.map((r) =>
    SettingsPatch.parse({ validFrom: r.validFrom, settings: r.patch }),
  );
  // The first patch must be complete: fill it from the defaults if needed.
  const [first, ...rest] = timeline;
  return first === undefined
    ? []
    : [
        { validFrom: first.validFrom, settings: { ...DEFAULT_SETTINGS, ...first.settings } },
        ...rest,
      ];
}

export async function loadProjection(db: Db, year: number): Promise<Projection | null> {
  const [row] = await db.select().from(projections).where(eq(projections.year, year));
  return row === undefined ? null : Projection.parse(row.data);
}

export async function loadTransactions(db: Db, year: number) {
  return db
    .select()
    .from(transactions)
    .where(
      and(
        gte(transactions.date, `${String(year)}-01-01`),
        lte(transactions.date, `${String(year)}-12-31`),
      ),
    )
    .orderBy(transactions.date, transactions.id);
}

/** Everything the engine needs for a year, loaded from the database. */
export async function cockpitInput(db: Db, year: number, asOf: IsoDate): Promise<CockpitInput> {
  const [timeline, projection, txs] = await Promise.all([
    loadTimeline(db),
    loadProjection(db, year),
    loadTransactions(db, year),
  ]);
  return {
    year,
    asOf,
    timeline,
    projection,
    transactions: txs.map((t) => ({
      id: t.id,
      date: t.date,
      amount: t.amount as Cents,
      kind: t.kind,
      vatAmount: t.vatAmount as Cents,
    })),
  };
}

export async function computeYear(
  db: Db,
  year: number,
  asOf: IsoDate,
): Promise<CockpitComputation> {
  return computeCockpit(await cockpitInput(db, year, asOf));
}

function urssafLabel(start: IsoDate, end: IsoDate): string {
  const year = start.slice(0, 4);
  const m1 = Number(start.slice(5, 7));
  const m2 = Number(end.slice(5, 7));
  return m1 === m2
    ? `Urssaf : ${MONTH_NAMES[m1 - 1] ?? ""} ${year}`
    : `Urssaf : T${String(Math.ceil(m2 / 3))} ${year}`;
}

/**
 * Recomputes every provision of the year and the generated Urssaf deadlines.
 * Deterministic: the same data and rates always give the same rows.
 */
export async function recomputeYear(
  db: Db,
  year: number,
  asOf: IsoDate,
): Promise<CockpitComputation> {
  const result = await computeYear(db, year, asOf);
  await db.transaction(async (tx) => {
    const ids = (await loadTransactions(tx, year)).map((t) => t.id);
    if (ids.length > 0) await tx.delete(provisions).where(inArray(provisions.transactionId, ids));
    if (result.provisions.length > 0) {
      await tx
        .insert(provisions)
        .values(result.provisions.map((p) => ({ ...p, rateVersion: result.rateVersion })));
    }

    const existing = await tx
      .select()
      .from(deadlines)
      .where(
        and(
          eq(deadlines.kind, "urssaf"),
          eq(deadlines.auto, true),
          gte(deadlines.periodStart, `${String(year)}-01-01`),
          lte(deadlines.periodStart, `${String(year)}-12-31`),
        ),
      );
    const keep = new Set<number>();
    for (const d of result.urssafDeadlines) {
      const match = existing.find(
        (e) => e.periodStart === d.periodStart && e.periodEnd === d.periodEnd,
      );
      if (match === undefined) {
        await tx.insert(deadlines).values({
          kind: "urssaf",
          auto: true,
          label: urssafLabel(d.periodStart, d.periodEnd),
          ...d,
        });
      } else {
        keep.add(match.id);
        if (match.paidOn === null) {
          await tx
            .update(deadlines)
            .set({ amountDue: d.amountDue, dueOn: d.dueOn })
            .where(eq(deadlines.id, match.id));
        }
      }
    }
    // Unpaid generated deadlines that no longer apply (e.g. periodicity changed).
    const stale = existing.filter((e) => !keep.has(e.id) && e.paidOn === null).map((e) => e.id);
    if (stale.length > 0) await tx.delete(deadlines).where(inArray(deadlines.id, stale));
  });
  return result;
}

/** Years with transactions that can be computed (to recompute after a settings change). */
export async function yearsWithData(db: Db): Promise<number[]> {
  const rows = await db.selectDistinct({ date: transactions.date }).from(transactions);
  return [...new Set(rows.map((r) => Number(r.date.slice(0, 4))))].filter(hasRates).sort();
}

/** Arbitrary key: every ledger write takes the same lock. */
const LEDGER_LOCK = 2_026_001;

/**
 * Runs a write and its recompute in one transaction: if the recompute fails, nothing is saved.
 * Writes run one at a time, otherwise two concurrent ones would each recompute the year
 * without the other's row.
 */
export async function ledgerWrite<T>(db: Db, write: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LEDGER_LOCK}::bigint)`);
    return write(tx);
  });
}

/**
 * Recomputes the years whose provisions were computed with other rates than today's (e.g. with
 * provisional ones before the year's table was published), or never computed: older versions
 * kept the row when the recompute failed. Run at startup: rates ship with the code.
 */
export async function recomputeOutdatedYears(db: Db, asOf: IsoDate): Promise<number[]> {
  return ledgerWrite(db, async (tx) => {
    const timeline = await loadTimeline(tx);
    const rows = await tx
      .select({
        date: transactions.date,
        kind: transactions.kind,
        amount: transactions.amount,
        vatAmount: transactions.vatAmount,
        version: provisions.rateVersion,
      })
      .from(transactions)
      .leftJoin(provisions, eq(provisions.transactionId, transactions.id));
    // Same rule as computeCockpit: receipts, and the VAT of expenses when it is recovered.
    const needsProvision = (r: (typeof rows)[number]) =>
      r.kind === "encaissement"
        ? r.amount !== 0
        : r.kind === "frais_pro" &&
          r.vatAmount !== 0 &&
          settingsAt(timeline, `${r.date.slice(0, 7)}-01`).tva === "assujetti";
    const years = rows
      .map((r) => ({ ...r, year: Number(r.date.slice(0, 4)) }))
      .filter((r) => hasRates(r.year))
      .filter((r) => (r.version === null ? needsProvision(r) : r.version !== rateVersion(r.year)))
      .map((r) => r.year);
    const outdated = [...new Set(years)].sort();
    for (const year of outdated) await recomputeYear(tx, year, asOf);
    return outdated;
  });
}
