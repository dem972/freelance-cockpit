// Shared helpers for the Claude Code hooks (see .claude/settings.json). No dependencies.
// Protocol: the hook reads a JSON event on stdin; exit 0 = allow, exit 2 = block, and stderr is
// shown to Claude so it can correct course.
import { existsSync, readFileSync, appendFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "../../..");

export async function readEvent() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return raw.trim() === "" ? {} : JSON.parse(raw);
}

export function block(reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}

/** spawnSync result: the executable is not installed (as opposed to a timeout, a crash…). */
export const toolMissing = (r) => r.error?.code === "ENOENT";

export const rel = (file) => relative(ROOT, resolve(ROOT, file)).split("\\").join("/");

export function readIfExists(file) {
  const abs = resolve(ROOT, file);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
}

/** Content of the file after an Edit / MultiEdit / Write, or null if it cannot be computed. */
export function contentAfter(toolName, input) {
  if (toolName === "Write") return input.content ?? "";
  const before = readIfExists(input.file_path);
  if (before === null) return null;
  const edits = toolName === "MultiEdit" ? (input.edits ?? []) : [input];
  let text = before;
  for (const e of edits) {
    if (typeof e.old_string !== "string" || !text.includes(e.old_string)) return null;
    text = e.replace_all
      ? text.split(e.old_string).join(e.new_string)
      : text.replace(e.old_string, () => e.new_string);
  }
  return text;
}

// --- files touched during a session (the Stop hook checks only those) -----------------

const touchedFile = (session) =>
  join(tmpdir(), "fc-harness", `${String(session ?? "default").replace(/[^\w-]/g, "_")}.touched`);

export function recordTouched(session, file) {
  const f = touchedFile(session);
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, `${rel(file)}\n`);
}

export function touched(session) {
  const f = touchedFile(session);
  if (!existsSync(f)) return [];
  return [...new Set(readFileSync(f, "utf8").split("\n").filter(Boolean))];
}

export function clearTouched(session) {
  rmSync(touchedFile(session), { force: true });
}

// --- rates rules (mirror of packages/engine/src/rates-sources.test.ts) -------------------

export const OFFICIAL_DOMAINS = [
  "urssaf.fr",
  "service-public.gouv.fr",
  "impots.gouv.fr",
  "legifrance.gouv.fr",
];

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

export function rateProblems(table, previous) {
  const problems = [];
  if (!isRecord(table) || !isRecord(table.rates)) {
    return ['the file must be {"year": <n>, "rates": {...}}'];
  }
  for (const [key, r] of Object.entries(table.rates)) {
    const where = `rates["${key}"]`;
    if (!isRecord(r)) {
      problems.push(`${where}: must be an object {value, unit, source_url, verified_on, note}`);
      continue;
    }
    const host = /^https:\/\/([^/:?#]+)/.exec(r.source_url ?? "")?.[1];
    if (host === undefined || !OFFICIAL_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`)))
      problems.push(`${where}: source_url must be https on ${OFFICIAL_DOMAINS.join(", ")}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.verified_on ?? ""))
      problems.push(`${where}: verified_on must be the ISO date the source was checked`);
    if (typeof r.note !== "string" || r.note.trim() === "")
      problems.push(`${where}: note is required (what the value is, from which page)`);
    if (r.flag !== undefined && !["conflict", "unverified"].includes(r.flag))
      problems.push(`${where}: flag must be "conflict" or "unverified"`);
    if (r.unit === "rate" && !(typeof r.value === "number" && r.value >= 0 && r.value < 1))
      problems.push(`${where}: a "rate" is a fraction (0.256 for 25,6 %)`);
    if (r.unit === "eur" && !(typeof r.value === "number" && r.value >= 0))
      problems.push(`${where}: an "eur" value is a non-negative number of euros`);
    if (!["rate", "eur", "date"].includes(r.unit))
      problems.push(`${where}: unit must be rate, eur or date`);
    const old = previous?.rates?.[key];
    if (old !== undefined && old.value !== r.value && old.verified_on === r.verified_on)
      problems.push(
        `${where}: value changed (${String(old.value)} → ${String(r.value)}) but verified_on did not: ` +
          "a new value needs the official source checked today (and the quote in the PR)",
      );
  }
  return problems;
}

// --- human-owned expectations -----------------------------------------------------------

/** Every object with level === "verified", keyed by its JSON path. */
export function verifiedEntries(node, path = "$", out = new Map()) {
  if (Array.isArray(node)) node.forEach((v, i) => verifiedEntries(v, `${path}[${i}]`, out));
  else if (node !== null && typeof node === "object") {
    if (node.level === "verified") out.set(path, JSON.stringify(node));
    for (const [k, v] of Object.entries(node)) verifiedEntries(v, `${path}.${k}`, out);
  }
  return out;
}

/**
 * Tolerances of the oracle test: their declarations and the full argument of every matcher that
 * uses one, also when it spans several lines. Layout is ignored (whitespace, trailing comma).
 */
export function tolerances(text) {
  const found = text.split("\n").filter((l) => /MONTHLY_ROUNDING\s*=|TOLERANCE/.test(l));
  for (const m of text.matchAll(/toBeLessThanOrEqual\(/g)) {
    const start = m.index + m[0].length;
    let end = start;
    for (let depth = 1; end < text.length; end++) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")" && --depth === 0) break;
    }
    found.push(`${m[0]}${text.slice(start, end).trim().replace(/,$/, "")})`);
  }
  return found.map((l) => l.trim().replace(/\s+/g, " ")).sort();
}
