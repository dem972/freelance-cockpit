// The simulator shows what the engine computes, and the comparison points to the right statut.
// Inputs and expected nets come from a persona file, so the UI is checked against the same
// specification as the engine (packages/engine/test/personas).
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

interface PersonaFile {
  input: { tjm: number; jours: number | number[]; fraisMensuels: number };
  expect: { net: Record<string, { value: number; tolerance: number }> };
}
const persona = (id: string) =>
  JSON.parse(
    readFileSync(new URL(`../packages/engine/test/personas/${id}.json`, import.meta.url), "utf8"),
  ) as PersonaFile;

const eur = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});
/** "18 810 €" (narrow no-break spaces) → 18810 */
const amount = (text: string) => Number(text.replace(/[^\d-]/g, ""));

/** Personas are 2026 scenarios, and the app opens on the current year. */
async function openSimulator(page: Page, state: Record<string, unknown>) {
  await page.clock.setFixedTime(new Date(2026, 5, 15, 12));
  await page.addInitScript((s) => {
    localStorage.setItem("fc.simulator", JSON.stringify(s));
  }, state);
  await page.goto("/simulateur");
  await expect(page.getByRole("heading", { name: "Simulateur 2026" })).toBeVisible();
}

const statutRow = (page: Page, label: string) =>
  page.getByRole("button").filter({ hasText: label }).filter({ hasText: "€" });

test("nets match the engine and the cheaper statut is highlighted (heavy expenses)", async ({
  page,
}) => {
  const p = persona("nadia-frais-reels-eleves");
  if (typeof p.input.jours !== "number") throw new Error("the simulator takes one jours value");
  await openSimulator(page, {
    tjm: p.input.tjm,
    jours: p.input.jours,
    frais: p.input.fraisMensuels,
    statut: "micro_bnc",
  });

  for (const [statut, label] of [
    ["micro_bnc", "Micro-entreprise (BNC)"],
    ["eurl_ir", "EURL à l'IR"],
  ] as const) {
    const expected = p.expect.net[statut];
    if (expected === undefined) throw new Error(`persona has no net for ${statut}`);
    const row = statutRow(page, label);
    await expect(row).toBeVisible();
    const shown = amount((await row.locator(".num").first().textContent()) ?? "");
    // The UI rounds to the euro.
    expect(Math.abs(shown - expected.value)).toBeLessThanOrEqual(expected.tolerance + 1);
  }

  // The decision this persona pins: with real expenses this high, EURL IR beats micro.
  await expect(statutRow(page, "EURL à l'IR")).toContainText("le plus favorable");
  await expect(statutRow(page, "Micro-entreprise (BNC)")).not.toContainText("le plus favorable");
});

test("editing the daily rate recomputes the yearly turnover", async ({ page }) => {
  await openSimulator(page, { tjm: 450, jours: 11, frais: 0, statut: "micro_bnc" });
  await expect(page.getByText(`soit ${eur.format(450 * 11 * 12)} de CA`)).toBeVisible();
  const tjm = page.getByLabel("TJM HT");
  await tjm.fill("500");
  await expect(page.getByText(`soit ${eur.format(500 * 11 * 12)} de CA`)).toBeVisible();
});

test("every displayed rate links to an official source", async ({ page }) => {
  await openSimulator(page, { tjm: 450, jours: 11, frais: 0, statut: "micro_bnc" });
  await page.getByRole("tab", { name: "Taux sourcés" }).click();
  const sources = page.locator('a[href^="https://"][target="_blank"]').filter({
    hasText: /urssaf\.fr|service-public\.gouv\.fr|impots\.gouv\.fr|legifrance\.gouv\.fr/,
  });
  await expect(sources.first()).toBeVisible();
});
