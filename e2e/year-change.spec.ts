// January of a year whose rates are not published yet: the app opens on it with last year's
// rates, says so, and still gives access to the previous year.
import { expect, test } from "@playwright/test";

// Far enough ahead to have no rate table for a long time: 2027 will get its own.
const YEAR = 2031;
const BANNER = new RegExp(`Taux ${String(YEAR)} non encore publiés : calcul provisoire`);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(YEAR, 0, 2, 12));
});

test("the simulator says its result is provisional, once", async ({ page }) => {
  await page.goto("/simulateur");
  await expect(page.getByRole("heading", { name: `Simulateur ${String(YEAR)}` })).toBeVisible();
  await expect(page.getByText("Micro-entreprise (BNC)").first()).toBeVisible();
  await expect(page.getByText(BANNER)).toHaveCount(1);
});

test("the previous years stay one click away, without the banner", async ({ page }) => {
  await page.goto("/simulateur");
  await page.getByRole("combobox", { name: "Année affichée" }).click();
  await page.getByRole("option", { name: "2026" }).click();
  await expect(page.getByRole("heading", { name: "Simulateur 2026" })).toBeVisible();
  await expect(page.getByText(BANNER)).toHaveCount(0);
});

for (const [route, content] of [
  ["/cockpit", `CA réalisé ${String(YEAR)}`],
  ["/rapports", "Situation actuelle"],
] as const)
  test(`@backend ${route} loads with the provisional banner`, async ({ page }) => {
    await page.goto(route);
    await expect(page.getByText(BANNER).first()).toBeVisible();
    // The optimizer behind Rapports replays the year ~30 times: several seconds.
    await expect(page.getByText(content).first()).toBeVisible({ timeout: 20_000 });
  });
