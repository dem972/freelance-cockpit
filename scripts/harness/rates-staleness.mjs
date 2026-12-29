#!/usr/bin/env node
// Lists rates whose `verified_on` is older than a threshold, so they get re-checked on their
// official source. Depends on today's date, which is why it is not a unit test.
//
//   node scripts/harness/rates-staleness.mjs [--days 180] [--today 2026-11-30] [--strict]
//
// In GitHub Actions each stale rate becomes a ::warning:: annotation. Exit code is 0 unless
// --strict is given and something is stale.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const days = Number(opt("days", "180"));
const today = opt("today", new Date().toISOString().slice(0, 10));
const strict = args.includes("--strict");
const gha = process.env.GITHUB_ACTIONS === "true";

const dir = join(import.meta.dirname, "../../packages/engine/rates");
const DAY = 86_400_000;
let stale = 0;

for (const file of readdirSync(dir).filter((f) => /^\d{4}\.json$/.test(f))) {
  const table = JSON.parse(readFileSync(join(dir, file), "utf8"));
  for (const [key, rate] of Object.entries(table.rates)) {
    const age = Math.floor((Date.parse(today) - Date.parse(rate.verified_on)) / DAY);
    const flagged = rate.flag !== undefined;
    if (age <= days && !flagged) continue;
    stale += 1;
    const why = flagged ? `flag "${rate.flag}"` : `checked ${age} days ago`;
    const line = `${file} ${key}: ${why} (${rate.verified_on}) → ${rate.source_url}`;
    console.log(gha ? `::warning file=packages/engine/rates/${file}::${line}` : line);
  }
}

console.log(
  stale === 0
    ? `All rates checked within ${days} days, none flagged.`
    : `${stale} rate(s) to re-check on their official source.`,
);
process.exit(strict && stale > 0 ? 1 : 0);
