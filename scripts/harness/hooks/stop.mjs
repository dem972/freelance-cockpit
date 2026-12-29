#!/usr/bin/env node
// Stop: before Claude ends its turn, run the checks covering the files it touched in this
// session (recorded by post-edit.mjs). On failure, exit 2 sends the output back to Claude, which
// keeps working. After 3 failed rounds it lets the turn end and warns the user instead of looping.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, clearTouched, readEvent, toolMissing, touched } from "./lib.mjs";

const MAX_ROUNDS = 3;
const event = await readEvent();
const files = touched(event.session_id).filter((f) => existsSync(join(ROOT, f)));
if (files.length === 0) process.exit(0);

const roundsFile = join(tmpdir(), "fc-harness", `${String(event.session_id ?? "default")}.rounds`);
const rounds = existsSync(roundsFile) ? Number(readFileSync(roundsFile, "utf8")) : 0;

const bin = (name) => join(ROOT, "node_modules/.bin", name);
const projects = new Set();
const tsc = new Set();
let python = false;
for (const f of files) {
  if (f.startsWith("packages/shared/")) {
    ["@fc/engine", "@fc/shared", "@fc/api", "@fc/web"].forEach((p) => projects.add(p));
    ["packages/shared", "packages/engine", "apps/api", "apps/web"].forEach((p) => tsc.add(p));
  } else if (f.startsWith("packages/engine/")) {
    projects.add("@fc/engine");
    ["packages/engine", "apps/api", "apps/web"].forEach((p) => tsc.add(p));
  } else if (f.startsWith("apps/api/") || f.startsWith("db/migrations/")) {
    projects.add("@fc/api");
    tsc.add("apps/api");
  } else if (f.startsWith("apps/web/")) {
    projects.add("@fc/web");
    tsc.add("apps/web");
  } else if (f.startsWith("apps/agent/")) {
    python = true;
  }
}

const checks = [];
const lintable = files.filter(
  (f) => /\.(ts|tsx|mjs)$/.test(f) && !f.startsWith("apps/web/src/components/ui/"),
);
if (lintable.length > 0)
  checks.push(["eslint", bin("eslint"), ["--max-warnings", "0", ...lintable]]);
for (const p of tsc) {
  checks.push([`tsc ${p}`, bin("tsc"), ["-p", join(p, "tsconfig.json")]]);
  if (existsSync(join(ROOT, p, "test/tsconfig.json")))
    checks.push([`tsc ${p}/test`, bin("tsc"), ["-p", join(p, "test/tsconfig.json")]]);
}
if (projects.size > 0) {
  // --passWithNoTests: a package without unit tests yet (apps/web) is not a failure.
  const args = ["run", "--passWithNoTests", ...[...projects].flatMap((p) => ["--project", p])];
  checks.push([`vitest ${[...projects].join(" ")}`, bin("vitest"), args]);
}
if (files.some((f) => f.startsWith("scripts/harness/"))) {
  checks.push([
    "harness self-tests",
    process.execPath,
    ["--test", "scripts/harness/**/*.test.mjs"],
  ]);
}
if (python) {
  const uv = (args) => ["uv", ["run", "--offline", ...args], "apps/agent"];
  checks.push(["ruff", ...uv(["ruff", "check", "src", "tests"])]);
  checks.push(["mypy", ...uv(["mypy"])]);
  checks.push(["pytest", ...uv(["pytest", "-q"])]);
}

const failures = [];
for (const [name, cmd, args, cwd = "."] of checks) {
  const r = spawnSync(cmd, args, { cwd: join(ROOT, cwd), encoding: "utf8", timeout: 240_000 });
  if (toolMissing(r)) continue; // CI still runs it
  if (r.error !== undefined || r.status !== 0) {
    // A timeout or an output overflow is a failure too: the check did not finish.
    const out = `${r.error?.message ?? ""}\n${r.stdout ?? ""}${r.stderr ?? ""}`
      .trim()
      .split("\n")
      .slice(-40)
      .join("\n");
    failures.push(`### ${name} failed\n${out}`);
  }
}

if (failures.length === 0) {
  clearTouched(event.session_id);
  rmSync(roundsFile, { force: true });
  process.exit(0);
}

if (rounds + 1 >= MAX_ROUNDS) {
  rmSync(roundsFile, { force: true });
  process.stdout.write(
    JSON.stringify({
      systemMessage: `Harness: checks still failing after ${MAX_ROUNDS} rounds (${failures.length} failing). Review before committing.`,
    }),
  );
  process.exit(0);
}
mkdirSync(join(tmpdir(), "fc-harness"), { recursive: true });
writeFileSync(roundsFile, String(rounds + 1));
process.stderr.write(
  `Checks for the files you changed are failing. Fix them before finishing ` +
    `(or explain why if the failure is not yours):\n\n${failures.join("\n\n")}\n`,
);
process.exit(2);
