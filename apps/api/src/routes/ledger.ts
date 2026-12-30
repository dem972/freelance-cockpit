import { and, eq, gt, gte, isNull, lte, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { hasRates } from "@fc/engine";
import {
  BalanceSnapshot,
  DeadlineInput,
  InvoiceInput,
  IsoDate,
  Projection,
  SettingsTimeline,
  TransactionInput,
} from "@fc/shared";
import type { Db } from "../db.js";
import {
  balanceSnapshots,
  deadlines,
  invoices,
  projections,
  provisions,
  settingsPatches,
  transactions,
} from "../db/schema.js";
import { idParam, notFound, parse, yearParam } from "../http.js";
import {
  ledgerWrite,
  loadProjection,
  loadTimeline,
  recomputeYear,
  yearsWithData,
} from "../services/ledger.js";

export interface LedgerDeps {
  db: Db;
  /** Today's date, injected so the API (and tests) control the clock. */
  today: () => IsoDate;
}

const yearOf = (date: string) => Number(date.slice(0, 4));

export function ledgerRoutes({ db, today }: LedgerDeps) {
  const app = new Hono();
  /** Call inside `ledgerWrite`, one year after the other: they share the transaction. */
  const recompute = async (tx: Db, ...years: number[]) => {
    for (const year of new Set(years)) await recomputeYear(tx, year, today());
  };
  const thisYear = () => yearOf(today());

  // --- Settings timeline -------------------------------------------------
  app.get("/settings", async (c) => c.json(await loadTimeline(db)));

  app.put("/settings", async (c) => {
    const timeline = parse(SettingsTimeline, await c.req.json());
    const saved = await ledgerWrite(db, async (tx) => {
      await tx.delete(settingsPatches);
      await tx
        .insert(settingsPatches)
        .values(timeline.map((p) => ({ validFrom: p.validFrom, patch: p.settings })));
      await recompute(tx, ...(await yearsWithData(tx)));
      return loadTimeline(tx);
    });
    return c.json(saved);
  });

  // --- Projection ---------------------------------------------------------
  app.get("/projections/:year", async (c) => {
    const year = yearParam(c.req.param("year"), thisYear());
    return c.json(await loadProjection(db, year));
  });

  app.put("/projections/:year", async (c) => {
    const year = yearParam(c.req.param("year"), thisYear());
    const projection = parse(Projection, { ...(await c.req.json<object>()), year });
    await ledgerWrite(db, async (tx) => {
      await tx
        .insert(projections)
        .values({ year, data: projection })
        .onConflictDoUpdate({
          target: projections.year,
          set: { data: projection, updatedAt: new Date() },
        });
      await recompute(tx, year);
    });
    return c.json(projection);
  });

  // --- Invoices ----------------------------------------------------------
  /** Issued during the year, or earlier and still unpaid. */
  app.get("/invoices", async (c) => {
    const year = yearParam(c.req.query("year"), thisYear());
    const rows = await db
      .select()
      .from(invoices)
      .where(
        and(
          or(gte(invoices.issuedOn, `${String(year)}-01-01`), isNull(invoices.paidOn)),
          lte(invoices.issuedOn, `${String(year)}-12-31`),
        ),
      )
      .orderBy(invoices.issuedOn, invoices.id);
    return c.json(rows);
  });

  app.post("/invoices", async (c) => {
    const input = parse(InvoiceInput, await c.req.json());
    const [row] = await db.insert(invoices).values(input).returning();
    return c.json(row, 201);
  });

  app.put("/invoices/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = parse(InvoiceInput, await c.req.json());
    const [row] = await db.update(invoices).set(input).where(eq(invoices.id, id)).returning();
    return row === undefined ? notFound() : c.json(row);
  });

  app.delete("/invoices/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const [row] = await db.delete(invoices).where(eq(invoices.id, id)).returning();
    return row === undefined ? notFound() : c.body(null, 204);
  });

  /** Marks an invoice paid and records the matching encaissement. */
  app.post("/invoices/:id/pay", async (c) => {
    const id = idParam(c.req.param("id"));
    const { date } = parse(z.object({ date: IsoDate }), await c.req.json());
    const transaction = await ledgerWrite(db, async (tx) => {
      const [invoice] = await tx
        .update(invoices)
        .set({ paidOn: date })
        .where(eq(invoices.id, id))
        .returning();
      if (invoice === undefined) notFound();
      const [created] = await tx
        .insert(transactions)
        .values({
          date,
          label: `Facture ${invoice.number} : ${invoice.client}`,
          amount: invoice.amountHt + invoice.vatAmount,
          vatAmount: invoice.vatAmount,
          kind: "encaissement",
          invoiceId: invoice.id,
        })
        .returning();
      await recompute(tx, yearOf(date));
      return created;
    });
    return c.json(transaction, 201);
  });

  // --- Transactions ------------------------------------------------------
  app.get("/transactions", async (c) => {
    const year = yearParam(c.req.query("year"), thisYear());
    const rows = await db
      .select()
      .from(transactions)
      .where(
        and(
          gte(transactions.date, `${String(year)}-01-01`),
          lte(transactions.date, `${String(year)}-12-31`),
        ),
      )
      .orderBy(transactions.date, transactions.id);
    const provs = await db.select().from(provisions);
    return c.json(
      rows.map((t) => ({
        ...t,
        provisions: provs
          .filter((p) => p.transactionId === t.id)
          .map((p) => ({ kind: p.kind, amount: p.amount, rateVersion: p.rateVersion })),
      })),
    );
  });

  app.post("/transactions", async (c) => {
    const input = parse(TransactionInput, await c.req.json());
    const row = await ledgerWrite(db, async (tx) => {
      const [created] = await tx.insert(transactions).values(input).returning();
      await recompute(tx, yearOf(input.date));
      return created;
    });
    return c.json(row, 201);
  });

  app.put("/transactions/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = parse(TransactionInput, await c.req.json());
    const row = await ledgerWrite(db, async (tx) => {
      const [before] = await tx.select().from(transactions).where(eq(transactions.id, id));
      if (before === undefined) notFound();
      const [updated] = await tx
        .update(transactions)
        .set(input)
        .where(eq(transactions.id, id))
        .returning();
      // A row can be moved out of a year without rates, not into one.
      await recompute(tx, ...[yearOf(before.date)].filter(hasRates), yearOf(input.date));
      return updated;
    });
    return c.json(row);
  });

  app.delete("/transactions/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    await ledgerWrite(db, async (tx) => {
      const [row] = await tx.delete(transactions).where(eq(transactions.id, id)).returning();
      if (row === undefined) notFound();
      await recompute(tx, ...[yearOf(row.date)].filter(hasRates));
    });
    return c.body(null, 204);
  });

  // --- Deadlines (échéancier) --------------------------------------------
  /** Periods starting or payments due during the year, plus earlier ones still unpaid. */
  app.get("/deadlines", async (c) => {
    const year = yearParam(c.req.query("year"), thisYear());
    const rows = await db
      .select()
      .from(deadlines)
      .where(
        and(
          or(
            gte(deadlines.periodStart, `${String(year)}-01-01`),
            gte(deadlines.dueOn, `${String(year)}-01-01`),
            and(isNull(deadlines.paidOn), gt(deadlines.amountDue, 0)),
          ),
          lte(deadlines.periodStart, `${String(year)}-12-31`),
        ),
      )
      .orderBy(deadlines.dueOn, deadlines.id);
    return c.json(rows);
  });

  app.post("/deadlines", async (c) => {
    const input = parse(DeadlineInput, await c.req.json());
    const [row] = await db
      .insert(deadlines)
      .values({ ...input, auto: false })
      .returning();
    return c.json(row, 201);
  });

  app.put("/deadlines/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const input = parse(DeadlineInput, await c.req.json());
    const [row] = await db.update(deadlines).set(input).where(eq(deadlines.id, id)).returning();
    return row === undefined ? notFound() : c.json(row);
  });

  app.delete("/deadlines/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    const [row] = await db
      .delete(deadlines)
      .where(and(eq(deadlines.id, id), eq(deadlines.auto, false)))
      .returning();
    return row === undefined ? notFound() : c.body(null, 204);
  });

  /** Pays a deadline: marks it paid and records the outgoing payment. */
  app.post("/deadlines/:id/pay", async (c) => {
    const id = idParam(c.req.param("id"));
    const body = parse(
      z.object({ date: IsoDate, amount: z.number().int().nonnegative().optional() }),
      await c.req.json(),
    );
    const transaction = await ledgerWrite(db, async (tx) => {
      const [current] = await tx.select().from(deadlines).where(eq(deadlines.id, id));
      if (current === undefined) notFound();
      const amount = body.amount ?? current.amountDue;
      await tx
        .update(deadlines)
        .set({ paidOn: body.date, paidAmount: amount })
        .where(eq(deadlines.id, id));
      const [created] = await tx
        .insert(transactions)
        .values({
          date: body.date,
          label: current.label,
          amount: -amount,
          vatAmount: 0,
          kind: "paiement_echeance",
          deadlineId: id,
        })
        .returning();
      await recompute(tx, yearOf(body.date));
      return created;
    });
    return c.json(transaction, 201);
  });

  // --- Bank balance snapshots ------------------------------------------------
  app.get("/balance", async (c) =>
    c.json(await db.select().from(balanceSnapshots).orderBy(balanceSnapshots.date)),
  );

  app.put("/balance", async (c) => {
    const snapshot = parse(BalanceSnapshot, await c.req.json());
    await db
      .insert(balanceSnapshots)
      .values(snapshot)
      .onConflictDoUpdate({
        target: balanceSnapshots.date,
        set: { amount: snapshot.amount },
      });
    return c.json(snapshot);
  });

  return app;
}
