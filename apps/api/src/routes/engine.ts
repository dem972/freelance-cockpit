import { Hono } from "hono";
import { z } from "zod";
import { getRateTable, hasRates, monthsFromTjm } from "@fc/engine";
import { compareStatuts, MODELE_SOCIAL_VERSION } from "@fc/engine/societe";
import { DEFAULT_SETTINGS, Settings, type Cents, type IsoDate } from "@fc/shared";
import { parse, yearParam } from "../http.js";

const SimulateInput = z.object({
  /** Defaults to the current year. */
  year: z.number().int().optional(),
  /** Euros HT per day. */
  tjm: z.number().min(0).max(100_000),
  /** One value for every month, or 12 values. */
  joursParMois: z.union([z.number().min(0).max(31), z.array(z.number().min(0).max(31)).length(12)]),
  /** Euros HT per month. */
  fraisMensuels: z.number().min(0).max(1_000_000).default(0),
  settings: Settings.partial().default({}),
});

/** The engine as a service: used by the agents (never compute amounts elsewhere). */
export function engineRoutes({ today }: { today: () => IsoDate }) {
  const app = new Hono();
  const thisYear = () => Number(today().slice(0, 4));

  app.post("/simulate", async (c) => {
    const input = parse(SimulateInput, await c.req.json());
    const year = input.year ?? thisYear();
    const settings = Settings.parse({ ...DEFAULT_SETTINGS, ...input.settings });
    const results = compareStatuts({
      year,
      months: monthsFromTjm({
        tjm: Math.round(input.tjm * 100) as Cents,
        joursParMois: input.joursParMois,
        fraisProMensuels: Math.round(input.fraisMensuels * 100) as Cents,
      }),
      timeline: [{ validFrom: `${String(year)}-01-01`, settings }],
    });
    return c.json(results);
  });

  app.get("/rates", (c) => {
    const year = yearParam(c.req.query("year"), thisYear());
    if (!hasRates(year)) return c.json({ error: "no rate table for this year" }, 404);
    return c.json({ ...getRateTable(year), modeleSocialVersion: MODELE_SOCIAL_VERSION });
  });

  return app;
}
