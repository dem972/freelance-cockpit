#!/usr/bin/env node
// PreToolUse (Bash): git guard rails. Commits must be signed off (DCO check in CI) and keep the
// maintainer's GPG signature; no force-push, no commit on main, no skipped hooks, no local env file.
import { spawnSync } from "node:child_process";
import { ROOT, block, readEvent } from "./lib.mjs";

const event = await readEvent();
const command = event.tool_input?.command;
if (typeof command !== "string") process.exit(0);

// Split on shell separators so `cd x && git commit …` is seen as its own segment.
const segments = command.split(/&&|\|\||;|\n/).map((s) => s.trim());
const git = segments.filter((s) => /(^|\s)git\s/.test(` ${s}`));

/** Branch naming rule (CLAUDE.md, Conventions). */
const BRANCH = /^(feat|fix|chore)-FRC-\d+-[a-z0-9]+(-[a-z0-9]+)*$/;

const branch = () =>
  spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  }).stdout.trim();

for (const s of git) {
  if (/\bgit\b.*\bcommit\b/.test(s)) {
    if (!/(\s-[a-zA-Z]*s\b|--signoff\b)/.test(s))
      block(
        "Blocked: commits must be signed off (`git commit -s`); the CI DCO check rejects others.",
      );
    if (/--no-gpg-sign|commit\.gpgsign\s*=\s*false/.test(s))
      block(
        "Blocked: the maintainer signs commits with GPG; do not disable it. Leave the commit to them.",
      );
    if (branch() === "main")
      block("Blocked: no commit on main. Create a branch `feat-FRC-<n>-<slug>` first.");
  }
  const created =
    /\bgit\b.*\b(?:checkout\s+-[bB]|switch\s+(?:-c|-C|--create)|branch)\s+(?!-)(\S+)/.exec(s)?.[1];
  if (created !== undefined && !BRANCH.test(created))
    block(
      `Blocked: branch "${created}" does not follow <feat|fix|chore>-FRC-<n>-<topic> ` +
        "(e.g. feat-FRC-0-changes-front).",
    );
  if (/--no-verify\b/.test(s)) block("Blocked: do not skip git hooks (--no-verify).");
  if (/\bgit\b.*\bpush\b/.test(s) && /(\s--force\b|\s-f\b|\s--force-with-lease\b|\s\+\S)/.test(s))
    block("Blocked: no force-push. Ask the maintainer.");
  if (
    /\bgit\b.*\bpush\b/.test(s) &&
    s.split(/\s+/).some((t) => t === "main" || t.endsWith(":main"))
  )
    block("Blocked: no push to main. Push the feature branch and open a pull request.");
  if (
    /\bgit\b.*\badd\b/.test(s) &&
    /(infra\/\.env\b|\.env(\s|$)|docker-compose\.local\.yml)/.test(s)
  )
    block("Blocked: local env files (infra/.env, docker-compose.local.yml) are never committed.");
}

process.exit(0);
