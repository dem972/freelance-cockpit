// 2 January 2027, before any 2027 rate is published: the app keeps working with the 2026 table,
// marked provisional, and a failed computation never leaves a half-done write.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { like } from "drizzle-orm";
import { DEFAULT_SETTINGS } from "@fc/shared";
import { createApp } from "./app.js";
import type { Db } from "./db.js";
import * as schema from "./db/schema.js";
import { recomputeOutdatedYears } from "./services/ledger.js";
import { testDb } from "../test/db.js";

interface Row {
  id: number;
}

let app: ReturnType<typeof createApp>;
let db: Db;

async function call(method: string, url: string, body?: unknown) {
  const init: RequestInit = { method, headers: { "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.request(`/api${url}`, init);
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

const encaissement = (date: string) => ({
  date,
  label: "Client",
  amount: 500_000,
  kind: "encaissement",
  vatAmount: 0,
  invoiceId: null,
  deadlineId: null,
});

beforeEach(async () => {
  // The API logs every 500; these tests assert on the status instead.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  db = await testDb();
  app = createApp({
    db,
    pingDb: () => Promise.resolve(true),
    today: () => "2027-01-02",
  });
});

describe("on 2027-01-02, without a 2027 rate table", () => {
  it.each(["/cockpit", "/alerts", "/optimize"])("GET %s answers for the new year", async (url) => {
    expect((await call("GET", url)).status).toBe(200);
  });

  it("GET /rates?year=2027 returns the 2026 table, marked provisional", async () => {
    const res = await call("GET", "/rates?year=2027");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provisional: true, sourceYear: 2026 });
  });

  it("POST /transactions dated 2027 is saved once, with its provisions", async () => {
    expect((await call("POST", "/transactions", encaissement("2027-01-02"))).status).toBe(201);
    const rows = (await call("GET", "/transactions?year=2027")).body as { provisions: unknown[] }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.provisions.length).toBeGreaterThan(0);
  });

  // What the December report reads when it runs on 1 January.
  it.each(["/cockpit", "/alerts", "/optimize", "/transactions"])(
    "GET %s?year=2026 still answers",
    async (url) => {
      expect((await call("GET", `${url}?year=2026`)).status).toBe(200);
    },
  );
});

describe("what was left unpaid in 2026", () => {
  const deadline = (label: string, month: string, dueOn: string, paidOn: string | null) => ({
    kind: "autre",
    label,
    periodStart: `2026-${month}-01`,
    periodEnd: "2026-12-31",
    dueOn,
    amountDue: 20_000,
    paidOn,
    paidAmount: paidOn === null ? null : 20_000,
  });
  const labels = async (url: string) =>
    ((await call("GET", url)).body as { label: string }[]).map((d) => d.label);

  it("a late deadline still raises its alert, and can be found to be paid", async () => {
    for (const d of [
      deadline("Novembre", "11", "2026-12-31", null),
      deadline("Octobre", "10", "2026-11-30", "2026-11-30"),
      deadline("T4", "12", "2027-01-31", null),
    ])
      expect((await call("POST", "/deadlines", d)).status).toBe(201);
    const alerts = (await call("GET", "/alerts")).body as { title: string; severity: string }[];
    expect(alerts).toContainEqual(
      expect.objectContaining({ title: "Novembre : en retard", severity: "critical" }),
    );
    expect(await labels("/deadlines?year=2027")).toEqual(["Novembre", "T4"]);
  });

  it("an unpaid invoice stays listed, a paid one does not", async () => {
    const invoice = { client: "C", dueOn: null, amountHt: 1, vatAmount: 0, note: null };
    await call("POST", "/invoices", {
      ...invoice,
      number: "A",
      issuedOn: "2026-12-01",
      paidOn: null,
    });
    await call("POST", "/invoices", {
      ...invoice,
      number: "B",
      issuedOn: "2026-12-01",
      paidOn: "2026-12-20",
    });
    const rows = (await call("GET", "/invoices?year=2027")).body as { number: string }[];
    expect(rows.map((r) => r.number)).toEqual(["A"]);
  });
});

describe("a write whose recompute fails", () => {
  const settings = [{ validFrom: "2026-01-01", settings: DEFAULT_SETTINGS }];
  const projection = {
    tjm: 50_000,
    joursParMois: Array<number>(12).fill(10),
    fraisMensuels: 0,
    conges: [],
    joursDepuisCalendrier: false,
  };
  let txId: number;
  let invoiceId: number;
  let deadlineId: number;

  /** Every table a write can touch. */
  const dump = async () => ({
    transactions: await db.select().from(schema.transactions).orderBy(schema.transactions.id),
    invoices: await db.select().from(schema.invoices),
    deadlines: await db.select().from(schema.deadlines).orderBy(schema.deadlines.id),
    provisions: await db.select().from(schema.provisions).orderBy(schema.provisions.id),
    settings: await db.select().from(schema.settingsPatches),
    projections: await db.select().from(schema.projections),
  });

  beforeEach(async () => {
    txId = ((await call("POST", "/transactions", encaissement("2027-01-02"))).body as Row).id;
    invoiceId = (
      (
        await call("POST", "/invoices", {
          number: "F-1",
          client: "Client",
          issuedOn: "2027-01-01",
          dueOn: "2027-01-31",
          amountHt: 100_000,
          vatAmount: 0,
          paidOn: null,
          note: null,
        })
      ).body as Row
    ).id;
    deadlineId = (
      (
        await call("POST", "/deadlines", {
          kind: "autre",
          label: "CFE",
          periodStart: "2027-01-01",
          periodEnd: "2027-12-31",
          dueOn: "2027-12-15",
          amountDue: 20_000,
          paidOn: null,
          paidAmount: null,
        })
      ).body as Row
    ).id;
    expect([txId, invoiceId, deadlineId].every(Number.isInteger)).toBe(true);
  });

  it.each([
    ["POST", (): string => "/transactions", encaissement("2027-01-03")],
    ["PUT", (): string => `/transactions/${String(txId)}`, encaissement("2027-01-04")],
    ["DELETE", (): string => `/transactions/${String(txId)}`, undefined],
    ["POST", (): string => `/invoices/${String(invoiceId)}/pay`, { date: "2027-01-02" }],
    ["POST", (): string => `/deadlines/${String(deadlineId)}/pay`, { date: "2027-01-02" }],
    ["PUT", (): string => "/settings", settings],
    ["PUT", (): string => "/projections/2027", projection],
  ] as const)("%s %s writes nothing", async (method, url, body) => {
    // An unreadable stored row makes the recompute throw: the settings for the projection
    // route (which replaces the stored projection), the projection for every other one.
    if (url() === "/projections/2027")
      await db
        .insert(schema.settingsPatches)
        .values({ validFrom: "2026-01-01", patch: { tva: "?" } });
    else await db.insert(schema.projections).values({ year: 2027, data: { tjm: "?" } });

    const before = await dump();
    expect((await call(method, url(), body)).status).toBe(500);
    expect(await dump()).toEqual(before);
  });
});

describe("a year before the first rate table", () => {
  it("refuses a transaction with a reason, and saves nothing", async () => {
    const res = await call("POST", "/transactions", encaissement("2020-06-01"));
    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toContain("2020");
    expect((await call("GET", "/transactions?year=2020")).body).toEqual([]);
  });

  it("a row saved by an earlier version blocks nothing and can be moved or deleted", async () => {
    const old = await db
      .insert(schema.transactions)
      .values([encaissement("2020-06-01"), encaissement("2020-07-01")] as never)
      .returning();
    const settings = [{ validFrom: "2026-01-01", settings: DEFAULT_SETTINGS }];
    expect((await call("PUT", "/settings", settings)).status).toBe(200);
    const [a, b] = old.map((t) => `/transactions/${String(t.id)}`);
    expect((await call("PUT", a ?? "", encaissement("2027-01-02"))).status).toBe(200);
    expect((await call("DELETE", b ?? "")).status).toBe(204);
  });
});

describe("recomputeOutdatedYears", () => {
  it("replaces provisions computed with other rates, and only those", async () => {
    await call("POST", "/transactions", encaissement("2027-01-02"));
    await call("POST", "/transactions", encaissement("2026-06-01"));
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([]);

    const expected = await db.select().from(schema.provisions);
    // As if 2027 had been computed with a table that has been replaced since.
    await db
      .update(schema.provisions)
      .set({ rateVersion: "2027-provisional-2026-00000000", amount: 1 })
      .where(like(schema.provisions.rateVersion, "2027-%"));
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([2027]);
    const after = await db.select().from(schema.provisions);
    const lines = (rows: typeof after) =>
      rows
        .map((p) => `${String(p.transactionId)} ${p.kind} ${String(p.amount)} ${p.rateVersion}`)
        .sort();
    expect(lines(after)).toEqual(lines(expected));
  });

  it("repairs a receipt saved without provisions by an earlier version", async () => {
    await db.insert(schema.transactions).values([
      { ...encaissement("2027-01-02"), kind: "encaissement" },
      { ...encaissement("2026-06-01"), kind: "frais_pro", amount: -1_000 },
    ]);
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([2027]);
    expect((await db.select().from(schema.provisions)).length).toBeGreaterThan(0);
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([]);
  });

  it("an expense's VAT needs a provision only when it is recovered", async () => {
    await db.insert(schema.transactions).values({
      ...encaissement("2027-01-02"),
      kind: "frais_pro",
      amount: -12_000,
      vatAmount: -2_000,
    });
    // Franchise (default): no provision to expect, so nothing to redo at every start.
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([]);

    await db.insert(schema.settingsPatches).values({
      validFrom: "2026-01-01",
      patch: { ...DEFAULT_SETTINGS, tva: "assujetti" },
    });
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([2027]);
    expect(await recomputeOutdatedYears(db, "2027-01-02")).toEqual([]);
  });
});
