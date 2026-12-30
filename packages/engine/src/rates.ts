import { RateTable, type Cents, type UsedRate } from "@fc/shared";
import rates2026 from "../rates/2026.json" with { type: "json" };
import { eurosToCents } from "./money.js";
import type { EngineWarning } from "./types.js";

const tables: Record<number, unknown> = { 2026: rates2026 };

export const AVAILABLE_YEARS = Object.keys(tables).map(Number);

export class NoRateTableError extends Error {
  constructor(readonly year: number) {
    super(`No rate table for year ${String(year)}`);
  }
}

/** A rate table as applied to a year, possibly borrowed from an earlier one. */
export interface AppliedRateTable extends RateTable {
  /** The year's own rates are not published yet: these are the ones of `sourceYear`. */
  provisional: boolean;
  /** Year the rates belong to (= `year` unless provisional). */
  sourceYear: number;
}

/** False for the years before the first table: nothing can be computed for them. */
export function hasRates(year: number): boolean {
  return AVAILABLE_YEARS.some((y) => y <= year);
}

/**
 * Returns the validated rate table for a year. Until the year has its own table, the latest
 * earlier one applies, marked provisional. Throws for a year before the first table.
 */
export function getRateTable(year: number): AppliedRateTable {
  if (!hasRates(year)) throw new NoRateTableError(year);
  const sourceYear = Math.max(...AVAILABLE_YEARS.filter((y) => y <= year));
  const { rates } = RateTable.parse(tables[sourceYear]);
  return { year, rates, provisional: sourceYear !== year, sourceYear };
}

/** What to tell the user about a year without its own rates, or null when it has them. */
export function provisionalMessage(year: number): string | null {
  const { provisional, sourceYear } = getRateTable(year);
  return provisional
    ? `Taux ${String(year)} non encore publiés : calcul provisoire avec les taux ${String(sourceYear)}.`
    : null;
}

export function provisionalWarnings(year: number): EngineWarning[] {
  const message = provisionalMessage(year);
  return message === null ? [] : [{ code: "taux_provisoires", message }];
}

/**
 * Rate accessor that records every value read, so each result can list the
 * exact sourced rates it relied on.
 */
export class Rates {
  readonly year: number;
  private readonly table: AppliedRateTable;
  /** Year the values belong to: earlier than `year` while its own are not published. */
  readonly sourceYear: number;
  private readonly used = new Map<string, UsedRate>();

  constructor(year: number) {
    this.year = year;
    this.table = getRateTable(year);
    this.sourceYear = this.table.sourceYear;
  }

  private get(key: string, unit: "rate" | "eur" | "date") {
    const entry = this.table.rates[key];
    if (entry === undefined) throw new Error(`Missing rate ${key} for ${String(this.year)}`);
    if (entry.unit !== unit) throw new Error(`Rate ${key} is ${entry.unit}, expected ${unit}`);
    this.used.set(key, { key, year: this.sourceYear, ...entry });
    return entry.value;
  }

  rate(key: string): number {
    return this.get(key, "rate") as number;
  }

  cents(key: string): Cents {
    return eurosToCents(this.get(key, "eur") as number);
  }

  date(key: string): string {
    return this.get(key, "date") as string;
  }

  usedRates(): UsedRate[] {
    return [...this.used.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
}
