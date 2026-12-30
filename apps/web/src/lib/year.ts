import { AVAILABLE_YEARS } from "@fc/engine";

const FIRST_YEAR = Math.min(...AVAILABLE_YEARS);

/** Today's year, never before the first one the engine can compute. */
export function currentYear(): number {
  return Math.max(new Date().getFullYear(), FIRST_YEAR);
}

/** Years the app can show, most recent first. */
export function selectableYears(): number[] {
  const last = currentYear();
  return Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => last - i);
}
