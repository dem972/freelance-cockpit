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

test("the copilot, bound to the current year, is not offered on a previous one", async ({
  page,
}) => {
  await page.goto("/simulateur");
  await expect(page.getByRole("button", { name: "Copilot" })).toBeVisible();
  await page.getByRole("combobox", { name: "Année affichée" }).click();
  await page.getByRole("option", { name: "2026" }).click();
  // The open list hides the page from roles: wait for the page to be back, on 2026.
  await expect(page.getByRole("heading", { name: "Simulateur 2026" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copilot" })).toHaveCount(0);
});

test("@backend a first forecast can be entered for the new year", async ({ page }) => {
  await page.goto("/reglages");
  // The API answers one request at a time: this one may wait for the optimizer of another test.
  await expect(page.getByText(`Prévisionnel ${String(YEAR)}`, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  // Not saved here: a forecast cannot be deleted, and it would stay in the database.
  await expect(page.getByRole("button", { name: "Enregistrer le prévisionnel" })).toBeEnabled();
});

test("a forecast that cannot be read cannot be overwritten", async ({ page }) => {
  await page.route("**/api/projections/*", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"internal"}' }),
  );
  await page.goto("/reglages");
  await expect(page.getByText("Erreur 500").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Enregistrer le prévisionnel" })).toHaveCount(0);
});
