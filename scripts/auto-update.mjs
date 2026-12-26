// Fork auto-update: bring this checkout up to date with the fork (origin) and with
// upstream, and keep the result only if it installs and typechecks.
//
//   node scripts/auto-update.mjs          update this checkout
//   node scripts/auto-update.mjs --push   also push the merged main to origin
//
// It does nothing on another branch or with uncommitted changes, and it never
// force pushes. A failure leaves the checkout on the commit it started from.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const UPSTREAM = "https://github.com/milind-soni/OpenMausBot.git";
const FETCH_TIMEOUT_MS = 5 * 60_000;

function git(cwd, args, timeout) {
  const result = spawnSync("git", args, {
    cwd,
    timeout,
    encoding: "utf8",
    // Never wait on a sign-in prompt nobody can see.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

function installAndCheck(cwd) {
  const { packageManager } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const pnpm = `npx --yes ${packageManager.split("+")[0]}`;
  for (const step of ["install --frozen-lockfile", "typecheck"]) {
    const result = spawnSync(`${pnpm} ${step}`, { cwd, shell: true, stdio: "inherit" });
    if (result.status !== 0) return false;
  }
  return true;
}

export function autoUpdate({ cwd = process.cwd(), push = false, check = installAndCheck, log = console.log } = {}) {
  const head = () => git(cwd, ["rev-parse", "HEAD"]).out;

  if (git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).out !== "main") return "skipped: not on main";
  if (git(cwd, ["status", "--porcelain", "--untracked-files=no"]).out) return "skipped: uncommitted changes";

  const start = head();
  // Only ever undoes merges this run made; the tree was clean when it started.
  const restore = () => git(cwd, ["reset", "--keep", start]);

  if (!git(cwd, ["remote"]).out.split("\n").includes("upstream")) git(cwd, ["remote", "add", "upstream", UPSTREAM]);

  for (const remote of ["origin", "upstream"]) {
    const fetched = git(cwd, ["fetch", "--no-tags", remote, "main"], FETCH_TIMEOUT_MS);
    if (!fetched.ok) {
      log(`could not fetch ${remote}: ${fetched.err || "timed out"}`);
      restore();
      return "failed: fetch";
    }
    const merged = git(cwd, ["merge", "--no-edit", "FETCH_HEAD"]);
    if (!merged.ok) {
      git(cwd, ["merge", "--abort"]);
      restore();
      log(`merge from ${remote} needs a person:\n${merged.out}\n${merged.err}`);
      return "failed: conflict";
    }
  }

  const updated = head() !== start;
  if (updated && !check(cwd)) {
    restore();
    // Put dependencies back to match the code that is about to run.
    check(cwd);
    return "failed: checks";
  }

  if (push && git(cwd, ["rev-list", "--count", "origin/main..HEAD"]).out !== "0") {
    const pushed = git(cwd, ["push", "origin", "main"], FETCH_TIMEOUT_MS);
    if (!pushed.ok) {
      log(`could not push to origin: ${pushed.err || "timed out"}`);
      return updated ? "updated, not pushed" : "failed: push";
    }
  }
  return updated ? "updated" : "already up to date";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = autoUpdate({ push: process.argv.includes("--push") });
  console.log(`auto-update: ${result}`);
  process.exitCode = result.startsWith("failed") ? 1 : 0;
}
