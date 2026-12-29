#!/usr/bin/env node
// PreToolUse (Bash): git guard rails. Commits must be signed off (DCO check in CI) and keep the
// maintainer's GPG signature; no force-push, no commit on main, no skipped hooks, no local env file.
import { spawnSync } from "node:child_process";
import { ROOT, block, readEvent } from "./lib.mjs";

const event = await readEvent();
const command = event.tool_input?.command;
if (typeof command !== "string") process.exit(0);

/**
 * Commands of a shell line, as word lists. Quotes are honoured and heredoc bodies dropped: a
 * separator, or a word such as "commit", inside a message, a pattern or a file is not a command.
 */
function commands(shell) {
  const line = shell.replace(/<<-?\s*(['"]?)(\w+)\1(.*)\n(?:[\s\S]*?\n)??\s*\2(?=\n|$)/g, "$3");
  const out = [[]];
  let word = null;
  let quote = null;
  const endWord = () => {
    if (word !== null) out.at(-1).push(word);
    word = null;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote !== null) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (c === "\\" && i + 1 < line.length) {
      if (line[++i] !== "\n") word = (word ?? "") + line[i];
    } else if (/[;&|\n()`]/.test(c)) {
      endWord();
      out.push([]);
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? "") + c;
  }
  endWord();
  // `bash -c "git …"`: look inside the script.
  return out.flatMap((words) => {
    const at = words.findIndex((w) => /^-[a-z]*c$/.test(w));
    return /(^|\/)(ba|z)?sh$/.test(words[0] ?? "") && at > 0
      ? commands(words[at + 1] ?? "")
      : [words];
  });
}

// Global git options followed by a separate value: `git -C dir commit`.
const WITH_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace"]);

// What may stand before the command itself: assignments, wrappers and their options, keywords.
const BEFORE_COMMAND =
  /^(\w+=.*|-.*|\d+[smh]?|sudo|env|command|exec|nohup|time|timeout|nice|xargs|if|then|elif|else|while|until|do|!|\{)$/s;

/** {sub, args, words} of a git command, or null. `sudo git …` counts, `echo git …` does not. */
function parseGit(words) {
  const at = words.findIndex((w) => !BEFORE_COMMAND.test(w));
  if (at === -1 || !/(^|\/)git$/.test(words[at])) return null;
  let i = at + 1;
  while (words[i]?.startsWith("-")) i += WITH_VALUE.has(words[i]) ? 2 : 1;
  return { sub: words[i], args: words.slice(i + 1), words: words.slice(at) };
}

/** Branch naming rule (CLAUDE.md, Conventions). */
const BRANCH = /^(feat|fix|chore)-FRC-\d+-[a-z0-9]+(-[a-z0-9]+)*$/;

const branch = () =>
  spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  }).stdout.trim();

/** Name of the branch a command creates, if any. */
function createdBranch({ sub, args }) {
  if (sub === "branch") return args[0]?.startsWith("-") ? undefined : args[0];
  const flags = { checkout: ["-b", "-B"], switch: ["-c", "-C", "--create"] }[sub] ?? [];
  const at = args.findIndex((a) => flags.includes(a));
  return at === -1 ? undefined : args[at + 1];
}

/** `git checkout -- file` restores files; other checkout / switch forms may change branch. */
const changesBranch = ({ sub, args }) =>
  sub === "switch" || (sub === "checkout" && !args.includes("--"));

let branchChanged = false;
for (const g of commands(command).map(parseGit)) {
  if (g === null) continue;
  const { sub, args, words } = g;
  branchChanged ||= changesBranch(g);
  if (sub === "commit") {
    // -s, alone or grouped (-as), but not the value of -m, -F, -C, -c or -t (-ms = message "s").
    const flags = args.filter((_, i) => !/^-[^-mFCct]*[mFCct]$/.test(args[i - 1] ?? ""));
    if (!flags.some((a) => a === "--signoff" || /^-[^-mFCct]*s/.test(a)))
      block(
        "Blocked: commits must be signed off (`git commit -s`); the CI DCO check rejects others.",
      );
    if (words.some((w) => w === "--no-gpg-sign" || /^commit\.gpgsign\s*=\s*false$/i.test(w)))
      block(
        "Blocked: the maintainer signs commits with GPG; do not disable it. Leave the commit to them.",
      );
    // The branch is read before the command runs, so it must not change on the way.
    if (branchChanged)
      block(
        "Blocked: change branch and commit in two separate commands, so the branch is checked.",
      );
    if (branch() === "main")
      block("Blocked: no commit on main. Create a branch `feat-FRC-<n>-<slug>` first.");
  }
  const created = createdBranch(g);
  if (created !== undefined && !BRANCH.test(created))
    block(
      `Blocked: branch "${created}" does not follow <feat|fix|chore>-FRC-<n>-<topic> ` +
        "(e.g. feat-FRC-0-changes-front).",
    );
  if (args.includes("--no-verify")) block("Blocked: do not skip git hooks (--no-verify).");
  if (sub === "push") {
    if (args.some((a) => a === "-f" || a.startsWith("--force") || a.startsWith("+")))
      block("Blocked: no force-push. Ask the maintainer.");
    if (args.some((a) => a === "main" || a.endsWith(":main")))
      block("Blocked: no push to main. Push the feature branch and open a pull request.");
  }
  if (sub === "add" && args.some((a) => /(\.env|docker-compose\.local\.yml)$/.test(a)))
    block("Blocked: local env files (infra/.env, docker-compose.local.yml) are never committed.");
}

process.exit(0);
