// End-to-end tests (e2e/). Two modes:
//   pnpm e2e                                   starts Vite; browser-only pages (simulator, demo)
//   E2E_BASE_URL=http://127.0.0.1:8380 pnpm e2e against a running stack: also @backend tests
// Browsers: pnpm exec playwright install chromium (once).
import { defineConfig, devices } from "@playwright/test";

const external = process.env.E2E_BASE_URL;
const ci = process.env.CI !== undefined;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci ? [["github"], ["list"]] : "list",
  use: {
    baseURL: external ?? "http://127.0.0.1:5173",
    locale: "fr-FR",
    timezoneId: "Europe/Paris",
    trace: "retain-on-failure",
  },
  // Without a database behind the app, tests that write data are skipped.
  ...(external === undefined ? { grepInvert: /@backend/ } : {}),
  ...(external === undefined
    ? {
        webServer: {
          command: "pnpm --filter @fc/web exec vite --host 127.0.0.1 --port 5173 --strictPort",
          url: "http://127.0.0.1:5173",
          reuseExistingServer: !ci,
          timeout: 120_000,
        },
      }
    : {}),
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
