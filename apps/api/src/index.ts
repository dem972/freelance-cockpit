import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { cloudflareAccess, serviceTokenOr } from "./auth.js";
import { createDb, ping, runMigrations } from "./db.js";
import { loadEnv } from "./env.js";
import { recomputeOutdatedYears } from "./services/ledger.js";

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
await runMigrations(db, env.MIGRATIONS_DIR);
try {
  const years = await recomputeOutdatedYears(db, new Date().toISOString().slice(0, 10));
  if (years.length > 0) console.log(`rates changed: recomputed ${years.join(", ")}`);
} catch (err) {
  // The app stays usable: the next write in the year recomputes it.
  console.error("recompute after a rate change failed", err);
}
const access =
  env.AUTH_MODE === "access"
    ? cloudflareAccess({
        teamDomain: env.CF_ACCESS_TEAM_DOMAIN ?? "",
        audience: env.CF_ACCESS_AUD ?? "",
        allowedEmails: (env.ALLOWED_EMAILS ?? "").split(","),
      })
    : undefined;
const auth =
  access !== undefined && env.AGENT_API_TOKEN !== undefined
    ? serviceTokenOr(env.AGENT_API_TOKEN, access)
    : access;
if (auth === undefined)
  console.warn("AUTH_MODE=none: API is NOT protected (local development only)");
const app = createApp({ db, pingDb: () => ping(db), ...(auth === undefined ? {} : { auth }) });

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`api listening on :${String(info.port)}`);
});
