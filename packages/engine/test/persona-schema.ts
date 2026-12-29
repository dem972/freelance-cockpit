// Persona scenarios: realistic freelancers and what the app must conclude about them.
// Amounts are in EUROS in the files (readable); the runner converts to cents.
//
// Expectation levels — how much each value can be trusted:
//   verified  checked by the maintainer on an official simulator (mon-entreprise.urssaf.fr,
//             impots.gouv.fr). Tight tolerance. Claude Code may not write or edit these (hook).
//   snapshot  what the engine returned when recorded: a regression guard, NOT a truth.
//             Refreshed with `pnpm personas:update` (verified values are never touched).
// Relations ("net.eurl_ir > net.micro_bnc") encode decisions and survive small rate changes.
import { Settings, Statut } from "@fc/shared";
import { z } from "zod";

const Euros = z.number();
const IsoDate = z.iso.date();

export const Verified = z.object({
  level: z.literal("verified"),
  value: Euros,
  tolerance: Euros.nonnegative(),
  /** Official simulator used, with the parameters entered. */
  reference: z.string().min(10),
  checked_on: IsoDate,
});
export const Snapshot = z.object({
  level: z.literal("snapshot"),
  value: Euros,
  tolerance: Euros.nonnegative().default(1),
});
export const Expected = z.discriminatedUnion("level", [Verified, Snapshot]);
export type Expected = z.infer<typeof Expected>;

const Metric = z.enum(["net", "cotisations", "impot", "cfp", "ca"]);
export type Metric = z.infer<typeof Metric>;
const ByStatut = z.partialRecord(Statut, Expected);

/** "<metric>.<statut> <op> <metric>.<statut>" or "<metric>.<statut> <op> <number>" */
export const RELATION =
  /^(net|cotisations|impot|cfp|ca)\.([a-z_]+)\s*(>=|<=|>|<|==)\s*(?:(net|cotisations|impot|cfp|ca)\.([a-z_]+)|(-?\d+(?:\.\d+)?))$/;

/** Settings as written in a persona: the amounts are euros, not the engine's integer cents. */
export const PersonaSettings = Settings.extend({
  autresRevenusImposables: Euros,
  capitalEtComptesCourants: Euros,
}).partial();
export type PersonaSettings = z.infer<typeof PersonaSettings>;

const Patch = z.object({ validFrom: IsoDate, settings: PersonaSettings });

const Transaction = z.object({
  id: z.number().int(),
  date: IsoDate,
  /** Signed, in euros: + money in, − money out. */
  amount: Euros,
  kind: z.enum(["encaissement", "frais_pro", "paiement_echeance", "autre"]),
  vat: Euros.default(0),
});

const Deadline = z.object({
  id: z.number().int(),
  kind: z.enum(["urssaf", "tva", "impot", "cfe", "autre"]),
  label: z.string(),
  dueOn: IsoDate,
  amountDue: Euros,
  paidOn: IsoDate.nullable().default(null),
});

export const Persona = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** Who this is, in French, as the user would describe themselves. */
  story: z.string().min(20),
  /** The decision or attention point this persona pins down. */
  decision: z.string().min(10),
  year: z.literal(2026),
  input: z.object({
    /** Daily rate excl. VAT. */
    tjm: Euros.positive(),
    /** Days billed per month: one number, or 12 values. */
    jours: z.union([z.number().nonnegative(), z.array(z.number().nonnegative()).length(12)]),
    fraisMensuels: Euros.nonnegative(),
    /** Household reference tax income N-2 (VFL eligibility). */
    rfrNMoins2: Euros.optional(),
    /** First patch = differences from DEFAULT_SETTINGS; amounts in euros. */
    timeline: z.array(Patch).min(1),
  }),
  /** Optional ledger state, for the cockpit alerts. */
  cockpit: z
    .object({
      asOf: IsoDate,
      /** Bank balance on 31/12 of the previous year. */
      openingBalance: Euros,
      transactions: z.array(Transaction).default([]),
      deadlines: z.array(Deadline).default([]),
      /** Use the input (tjm, jours, frais) as the forecast. */
      projection: z.boolean().default(false),
    })
    .optional(),
  expect: z.object({
    net: ByStatut.default({}),
    cotisations: ByStatut.default({}),
    impot: ByStatut.default({}),
    relations: z.array(z.string().regex(RELATION)).default([]),
    warnings: z
      .partialRecord(
        Statut,
        z.object({
          present: z.array(z.string()).default([]),
          absent: z.array(z.string()).default([]),
        }),
      )
      .default({}),
    /** Alert keys; a trailing * matches any suffix. Needs `cockpit`. */
    alerts: z
      .object({
        present: z.array(z.string()).default([]),
        absent: z.array(z.string()).default([]),
        /** The first alert (most severe) has this key prefix. */
        first: z.string().optional(),
      })
      .optional(),
    optimizer: z
      .object({
        /** Option ids that must appear among the options better than the baseline. */
        better: z.array(z.string()).default([]),
        /** Option ids that must NOT be offered as an improvement. */
        not_better: z.array(z.string()).default([]),
        /** Expected first (best) option id, or "actuel" when nothing beats the baseline. */
        best: z.string().optional(),
      })
      .optional(),
    /** Advice or checks the app does not provide yet: reported as todo, the backlog. */
    pending: z.array(z.string()).default([]),
  }),
});
export type Persona = z.infer<typeof Persona>;
export { Metric };
