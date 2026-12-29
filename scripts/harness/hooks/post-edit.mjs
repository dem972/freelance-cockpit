#!/usr/bin/env node
// PostToolUse (Edit|MultiEdit|Write): formats the file, lints it, and records it for the Stop
// hook. Lint errors are sent back to Claude (exit 2) so it fixes them right away.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, readEvent, recordTouched, rel, toolMissing } from "./lib.mjs";

const event = await readEvent();
const path = event.tool_input?.file_path;
if (typeof path !== "string") process.exit(0);
const file = rel(path);
if (file.startsWith("..") || !existsSync(join(ROOT, file))) process.exit(0);
recordTouched(event.session_id, file);

const bin = (name) => join(ROOT, "node_modules/.bin", name);
const run = (cmd, args, cwd = ROOT) =>
  spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 120_000 });

const vendored = file.startsWith("apps/web/src/components/ui/");

if (/\.(ts|tsx|js|mjs|json|md|css|ya?ml)$/.test(file) && existsSync(bin("prettier"))) {
  run(bin("prettier"), ["--write", "--log-level", "warn", "--ignore-unknown", file]);
}

if (/\.(ts|tsx|mjs)$/.test(file) && !vendored && existsSync(bin("eslint"))) {
  const r = run(bin("eslint"), ["--max-warnings", "0", file]);
  if (r.status !== 0) {
    process.stderr.write(`ESLint found problems in ${file}; fix them now:\n${r.stdout}${r.stderr}`);
    process.exit(2);
  }
}

if (file.startsWith("apps/agent/") && file.endsWith(".py")) {
  const agent = join(ROOT, "apps/agent");
  const local = file.slice("apps/agent/".length);
  run("uv", ["run", "--offline", "ruff", "format", local], agent);
  const r = run("uv", ["run", "--offline", "ruff", "check", "--fix", local], agent);
  if (!toolMissing(r) && (r.error !== undefined || r.status !== 0)) {
    const out = `${r.error?.message ?? ""}\n${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
    process.stderr.write(`ruff found problems in ${file}; fix them now:\n${out}\n`);
    process.exit(2);
  }
}

process.exit(0);
