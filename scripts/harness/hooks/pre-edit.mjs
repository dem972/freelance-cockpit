#!/usr/bin/env node
// PreToolUse (Edit|MultiEdit|Write): blocks edits that would break traceability or touch
// human-owned expectations. Runs before the file changes.
import {
  block,
  contentAfter,
  readEvent,
  readIfExists,
  rateProblems,
  rel,
  toleranceLines,
  verifiedEntries,
} from "./lib.mjs";

const event = await readEvent();
const input = event.tool_input ?? {};
if (typeof input.file_path !== "string") process.exit(0);
const file = rel(input.file_path);
const after = contentAfter(event.tool_name, input);
if (after === null) process.exit(0); // the edit itself will fail; nothing to judge
const before = readIfExists(file);

// 1. Rate tables: valid JSON, official sources, a changed value comes with a new verified_on.
if (/^packages\/engine\/rates\/\d{4}\.json$/.test(file)) {
  let table;
  try {
    table = JSON.parse(after);
  } catch (e) {
    block(`${file}: invalid JSON after this edit (${e.message}).`);
  }
  let previous;
  try {
    previous = before === null ? undefined : JSON.parse(before);
  } catch {
    previous = undefined;
  }
  const problems = rateProblems(table, previous);
  if (problems.length > 0) {
    block(
      `Blocked: ${file} would break the rates rules (CONTRIBUTING.md):\n- ${problems.join("\n- ")}\n` +
        "If you do not have the official source and quote, stop and ask the user for them.",
    );
  }
}

// 2. Oracle tolerances are owned by the human.
if (file === "packages/engine/src/oracle.test.ts" && before !== null) {
  const a = toleranceLines(before).join("\n");
  const b = toleranceLines(after).join("\n");
  if (a !== b) {
    block(
      "Blocked: oracle tolerances are owned by the maintainer (CLAUDE.md, invariant 5). " +
        "Do not loosen or change them to make a test pass; report the discrepancy and its size instead.",
    );
  }
}

// 3. Persona expectations marked "verified" were checked by hand on the official simulators.
if (/^packages\/engine\/test\/personas\/.+\.json$/.test(file)) {
  let next;
  try {
    next = JSON.parse(after);
  } catch (e) {
    block(`${file}: invalid JSON after this edit (${e.message}).`);
  }
  const was = before === null ? new Map() : verifiedEntries(JSON.parse(before));
  const now = verifiedEntries(next);
  const changed = [...new Set([...was.keys(), ...now.keys()])].filter(
    (k) => was.get(k) !== now.get(k),
  );
  if (changed.length > 0) {
    block(
      `Blocked: ${file} changes "verified" expectations (${changed.join(", ")}).\n` +
        "Those values were checked by the maintainer on the official simulators (CLAUDE.md, invariant 5). " +
        'Use level "snapshot" or "relation" for new expectations, and report a mismatch instead of editing it.',
    );
  }
}

process.exit(0);
