// Self-tests of the Claude Code hooks: pnpm harness:test
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { toolMissing } from "./hooks/lib.mjs";

const ROOT = join(import.meta.dirname, "../..");
const hook = (name, event) =>
  spawnSync(process.execPath, [join(import.meta.dirname, "hooks", name)], {
    input: JSON.stringify(event),
    encoding: "utf8",
  });
const allowed = (r) => assert.equal(r.status, 0, r.stderr);
const blocked = (r, pattern) => {
  assert.equal(r.status, 2, "expected the hook to block");
  assert.match(r.stderr, pattern);
};

const RATES = join(ROOT, "packages/engine/rates/2026.json");
const rates = readFileSync(RATES, "utf8");
const edit = (file_path, old_string, new_string) => ({
  tool_name: "Edit",
  tool_input: { file_path, old_string, new_string },
});

test("rates: a note-only edit is allowed", () => {
  allowed(
    hook("pre-edit.mjs", edit(RATES, '"note": "Taux global AE en BNC', '"note": "Taux AE BNC')),
  );
});

test("rates: a value changed without a new verified_on is blocked", () => {
  blocked(
    hook("pre-edit.mjs", edit(RATES, '"value": 0.256', '"value": 0.261')),
    /verified_on did not/,
  );
});

test("rates: a non-official source is blocked", () => {
  const url = /"source_url": "([^"]+)"/.exec(rates)[1];
  blocked(
    hook(
      "pre-edit.mjs",
      edit(RATES, `"source_url": "${url}"`, '"source_url": "https://blog.example.com/taux"'),
    ),
    /source_url must be https/,
  );
});

test("rates: a percent typed as-is is blocked", () => {
  blocked(
    hook(
      "pre-edit.mjs",
      edit(
        RATES,
        '"value": 0.256,\n      "unit": "rate",\n      "source_url"',
        '"value": 25.6,\n      "unit": "rate",\n      "source_url"',
      ),
    ),
    /fraction/,
  );
});

test("rates: broken JSON is blocked", () => {
  blocked(hook("pre-edit.mjs", edit(RATES, '"year": 2026,', '"year": 2026')), /invalid JSON/);
});

test("rates: a missing or malformed collection or entry is blocked", () => {
  const write = (table) =>
    hook("pre-edit.mjs", {
      tool_name: "Write",
      tool_input: { file_path: RATES, content: JSON.stringify(table) },
    });
  blocked(write({ year: 2026, rates: null }), /the file must be/);
  blocked(write({ year: 2026, rates: [] }), /the file must be/);
  blocked(write({ year: 2026, rates: { "a.b": null } }), /must be an object/);
  blocked(write({ year: 2026, rates: { "a.b": 0.1 } }), /must be an object/);
});

test("oracle: loosening a tolerance is blocked, other edits are allowed", () => {
  const oracle = join(ROOT, "packages/engine/src/oracle.test.ts");
  blocked(
    hook("pre-edit.mjs", edit(oracle, "MONTHLY_ROUNDING = 6", "MONTHLY_ROUNDING = 60")),
    /owned by the maintainer/,
  );
  // The CFP assertion has its argument on its own line.
  blocked(
    hook("pre-edit.mjs", edit(oracle, "      MONTHLY_ROUNDING,\n", "      600,\n")),
    /owned by the maintainer/,
  );
  allowed(
    hook("pre-edit.mjs", edit(oracle, "(\n      MONTHLY_ROUNDING,\n    )", "(MONTHLY_ROUNDING)")),
  );
  allowed(hook("pre-edit.mjs", edit(oracle, "const euros =", "const toEuros =")));
});

test("personas: verified expectations cannot be written by Claude, snapshots can", () => {
  const file_path = join(ROOT, "packages/engine/test/personas/zz-hook-test.json");
  const write = (expect) => ({
    tool_name: "Write",
    tool_input: { file_path, content: JSON.stringify({ id: "x", expect }) },
  });
  blocked(
    hook("pre-edit.mjs", write({ net: { micro_bnc: { level: "verified", value: 1 } } })),
    /verified/,
  );
  allowed(hook("pre-edit.mjs", write({ net: { micro_bnc: { level: "snapshot", value: 1 } } })));
});

const bash = (command) => hook("pre-bash.mjs", { tool_name: "Bash", tool_input: { command } });

test("git: commit needs a sign-off and keeps GPG", () => {
  blocked(bash('git commit -m "x"'), /signed off/);
  blocked(bash('git -C apps commit -am "-s"'), /signed off/);
  blocked(bash("(git commit -ms)"), /signed off/);
  blocked(bash("GIT_EDITOR=true sudo -E git commit -m x"), /signed off/);
  blocked(bash("if true; then git commit -m x; fi"), /signed off/);
  blocked(bash(`bash -c 'cd x; git commit -m "y"'`), /signed off/);
  blocked(bash("cat > f <<'E'\ndon't\nE\ngit commit -m x"), /signed off/);
  blocked(bash('cd apps && git commit -s --no-gpg-sign -m "x"'), /GPG/);
  blocked(bash('git -c commit.gpgsign=false commit -s -m "x"'), /GPG/);
});

test("git: force-push, push to main, --no-verify and env files are blocked", () => {
  blocked(bash("git push --force origin feat-x"), /force-push/);
  blocked(bash("git push origin main"), /main/);
  blocked(bash("git push --no-verify origin feat-x"), /no-verify/); // same on any branch
  blocked(bash("git add -f infra/.env"), /never committed/);
});

test("git: changing branch and committing takes two commands", () => {
  blocked(bash("git switch main && git commit -s -m x"), /two separate commands/);
  blocked(bash("git checkout -b feat-FRC-1-x; git commit -s -m x"), /two separate commands/);
  allowed(bash("git switch main && git status"));
});

test("git: new branches follow <type>-FRC-<n>-<topic>", () => {
  blocked(bash("git switch -c my-feature"), /does not follow/);
  blocked(bash("git checkout -b feature-FRC-1-x"), /does not follow/);
  blocked(bash("git branch feat-frc-2-Upper"), /does not follow/);
  allowed(bash("git switch -c feat-FRC-0-changes-front"));
  allowed(bash("git checkout -b fix-FRC-12-vfl-eligibility"));
  allowed(bash("git branch chore-FRC-3-deps"));
  allowed(bash("git branch --show-current"));
  allowed(bash("git branch -d old-branch"));
});

test("git: ordinary commands are allowed", () => {
  allowed(bash("git status && git diff --stat"));
  allowed(bash("git push -u origin feat-FRC-1-harness"));
  allowed(bash("git push -u origin feat-FRC-2-" + "main-menu")); // "main" inside a branch name
  allowed(bash("git push -u origin feat-FRC-1-commit-guard")); // "commit" in a branch name
  allowed(bash("git log --oneline --grep='commit'"));
  allowed(bash("printf '%s\\n' git commit")); // printed, not run
  allowed(bash("grep -rn git commit.md"));
  allowed(bash('git log --grep="a && git commit"')); // a separator inside quotes
  allowed(bash("cat > notes.md <<'E'\ngit commit -m x\nE")); // text written to a file
  allowed(bash("ls -la"));
});

test("only a missing executable is skipped, not a check that timed out", () => {
  assert.equal(toolMissing(spawnSync("fc-no-such-tool")), true);
  const slow = spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { timeout: 50 });
  assert.equal(slow.error.code, "ETIMEDOUT");
  assert.equal(toolMissing(slow), false);
});
