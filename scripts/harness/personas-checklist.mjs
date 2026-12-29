#!/usr/bin/env node
// Prints, for every persona, what to enter on the official simulators to verify its expected
// amounts by hand, and how to record the result. Only the maintainer writes "verified" values.
//
//   node scripts/harness/personas-checklist.mjs [persona-id]
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";

// Node runs the TypeScript of @fc/shared as is, but its imports are written "./x.js".
registerHooks({
  resolve: (specifier, context, next) =>
    next(
      context.parentURL?.includes("/packages/shared/src/")
        ? specifier.replace(/^(\.\/.+)\.js$/, "$1.ts")
        : specifier,
      context,
    ),
});
const { DEFAULT_SETTINGS } = await import("../../packages/shared/src/settings.ts");
/** Same defaults as the persona runner, in euros like the persona files. */
const DEFAULTS = {
  ...DEFAULT_SETTINGS,
  autresRevenusImposables: DEFAULT_SETTINGS.autresRevenusImposables / 100,
  capitalEtComptesCourants: DEFAULT_SETTINGS.capitalEtComptesCourants / 100,
};

const dir = join(import.meta.dirname, "../../packages/engine/test/personas");
const only = process.argv[2];
const fr = (n) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(n);
const SIMULATORS = {
  micro_bnc: "mon-entreprise.urssaf.fr → simulateur « Auto-entrepreneur »",
  eurl_ir: "mon-entreprise.urssaf.fr → simulateur « EURL » (option IR)",
  eurl_is: "mon-entreprise.urssaf.fr → simulateur « EURL » (option IS)",
  sasu: "mon-entreprise.urssaf.fr → simulateur « SASU »",
  portage: "simulateur de la société de portage (frais de gestion du contrat)",
};

for (const file of readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()) {
  const p = JSON.parse(readFileSync(join(dir, file), "utf8"));
  if (only !== undefined && p.id !== only) continue;
  const jours =
    typeof p.input.jours === "number"
      ? p.input.jours * 12
      : p.input.jours.reduce((a, b) => a + b, 0);
  const ca = p.input.tjm * jours;
  const s = { ...DEFAULTS, ...p.input.timeline[0].settings };
  const pending = Object.entries(p.expect.net ?? {}).filter(([, e]) => e.level !== "verified");
  if (pending.length === 0) continue;

  console.log(`\n=== ${p.id} ===\n${p.story}\nDécision : ${p.decision}`);
  console.log(
    `Année ${p.year} · CA HT ${fr(ca)} € (${fr(p.input.tjm)} €/j × ${fr(jours)} j) · frais ${fr(p.input.fraisMensuels * 12)} €/an`,
  );
  const foyer = [
    `situation ${s.situationFamiliale}`,
    `${fr(s.parts)} part(s)`,
    `autres revenus imposables du foyer ${fr(s.autresRevenusImposables)} €`,
  ];
  if (s.versementLiberatoire) foyer.push("versement libératoire demandé");
  if (p.input.rfrNMoins2 !== undefined) foyer.push(`RFR N-2 ${fr(p.input.rfrNMoins2)} €`);
  if (s.acreDebutActivite) foyer.push(`Acre, début d'activité ${s.acreDebutActivite}`);
  if (s.caisse === "cipav") foyer.push("profession libérale réglementée (Cipav)");
  foyer.push(
    `${fr(s.partRemuneration * 100)} % du résultat en rémunération`,
    `capital + comptes courants ${fr(s.capitalEtComptesCourants)} €`,
    `frais de gestion portage ${fr(s.fraisGestionPortage * 100)} %`,
  );
  if (p.input.timeline.length > 1)
    foyer.push(`changements en cours d'année : ${JSON.stringify(p.input.timeline.slice(1))}`);
  console.log(`Foyer / options : ${foyer.join(" · ")}`);
  for (const [statut, e] of pending) {
    console.log(
      `  - ${statut.padEnd(9)} engine ${fr(e.value)} € net/an → vérifier sur ${SIMULATORS[statut]}`,
    );
  }
}

console.log(`
Pour enregistrer une valeur vérifiée, remplace l'entrée dans le fichier JSON du persona :
  "micro_bnc": { "level": "verified", "value": <net lu sur le simulateur>, "tolerance": 20,
                 "reference": "<simulateur + paramètres saisis>", "checked_on": "<AAAA-MM-JJ>" }
Le net du moteur = CA − frais − cotisations − CFP − impôt sur le revenu attribuable à l'activité
(marginal sur le foyer). Compare la même grandeur ; un écart de quelques euros vient des arrondis
à l'euro des simulateurs officiels. Un écart plus grand est un résultat : garde ta valeur, le test
échouera et montrera l'écart à corriger dans le moteur.`);
