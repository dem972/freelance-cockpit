// Ledger entry against a running stack (API + Postgres): E2E_BASE_URL=http://127.0.0.1:8380.
// Each test cleans up what it creates.
import { expect, test } from "@playwright/test";

const LABEL_PREFIX = "E2E client ";
/** The app opens on the current year: the browser clock is set to this one. */
const YEAR = 2026;

// Through the API, so nothing stays in the ledger when a step of the test fails.
test.afterEach(async ({ request }, { testId, retry }) => {
  const label = `${LABEL_PREFIX}${testId}-${String(retry)}`;
  const res = await request.get(`/api/transactions?year=${String(YEAR)}`);
  expect(res.ok()).toBe(true);
  const rows = (await res.json()) as { id: number; label: string }[];
  for (const row of rows.filter((r) => r.label === label))
    expect((await request.delete(`/api/transactions/${String(row.id)}`)).ok()).toBe(true);
});

test("@backend a client payment can be added, then deleted", async ({ page }, {
  testId,
  retry,
}) => {
  const label = `${LABEL_PREFIX}${testId}-${String(retry)}`;
  await page.clock.setFixedTime(new Date(YEAR, 5, 15, 12));
  await page.goto("/saisie");

  const form = page.locator("form").filter({ hasText: "Nouveau mouvement" });
  await form.getByLabel("Date").fill(`${String(YEAR)}-06-15`);
  await form.getByLabel("Libellé").fill(label);
  await form.getByLabel("Montant TTC").fill("1200");
  await form.getByRole("button", { name: "Ajouter" }).click();

  await expect(page.getByText("Mouvement ajouté")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: label });
  await expect(row).toBeVisible();
  // A client payment creates provisions (Urssaf, CFP, tax) right away.
  await expect(row).toContainText("€");

  await row.getByRole("button", { name: `Supprimer ${label}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Supprimer" }).click();
  await expect(page.getByText("Mouvement supprimé")).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("@backend the API answers through the same origin as the app", async ({ request }) => {
  const health = await request.get("/api/health");
  expect(health.ok()).toBe(true);
});
