// Ledger entry against a running stack (API + Postgres): E2E_BASE_URL=http://127.0.0.1:8380.
// Each test cleans up what it creates.
import { expect, test } from "@playwright/test";

test("@backend a client payment can be added, then deleted", async ({ page }) => {
  const label = `E2E client ${String(Date.now())}`;
  await page.goto("/saisie");

  const form = page.locator("form").filter({ hasText: "Nouveau mouvement" });
  await form.getByLabel("Libellé").fill(label);
  await form.getByLabel("Montant TTC").fill("1200");
  await form.getByRole("button", { name: "Ajouter" }).click();

  await expect(page.getByText("Mouvement ajouté")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: label });
  await expect(row).toBeVisible();
  // A client payment creates provisions (Urssaf, CFP, tax) right away.
  await expect(row).toContainText("€");

  await row.getByRole("button", { name: `Supprimer ${label}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Supprimer" }).click();
  await expect(page.getByText("Mouvement supprimé")).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("@backend the API answers through the same origin as the app", async ({ request }) => {
  const health = await request.get("/api/health");
  expect(health.ok()).toBe(true);
});
