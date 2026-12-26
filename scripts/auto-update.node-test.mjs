// Run with: node --test scripts/auto-update.node-test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { autoUpdate } from "./auto-update.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function commit(cwd, file, text) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-m", `${file}: ${text}`);
}

/** upstream, a fork of it (origin), and a checkout of the fork. */
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "auto-update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  git(root, "init", "-b", "main", upstream);
  const configure = (cwd) => {
    git(cwd, "config", "user.name", "Test");
    git(cwd, "config", "user.email", "test@example.invalid");
  };
  configure(upstream);
  commit(upstream, "a.txt", "one");
  const origin = join(root, "origin.git");
  git(root, "clone", "--bare", upstream, origin);
  const work = join(root, "work");
  git(root, "clone", origin, work);
  configure(work);
  git(work, "remote", "add", "upstream", upstream);
  return { upstream, origin, work };
}

const quiet = () => {};

test("merges upstream and pushes it to the fork", (t) => {
  const { upstream, origin, work } = setup(t);
  commit(upstream, "b.txt", "new");
  assert.equal(autoUpdate({ cwd: work, push: true, check: () => true, log: quiet }), "updated");
  assert.equal(git(origin, "rev-parse", "main"), git(work, "rev-parse", "HEAD"));
});

test("does nothing when already up to date", (t) => {
  const { work } = setup(t);
  const check = () => assert.fail("checks should not run");
  assert.equal(autoUpdate({ cwd: work, check, log: quiet }), "already up to date");
});

test("rolls back and does not push when checks fail", (t) => {
  const { upstream, origin, work } = setup(t);
  const before = git(work, "rev-parse", "HEAD");
  commit(upstream, "b.txt", "broken");
  assert.equal(autoUpdate({ cwd: work, push: true, check: () => false, log: quiet }), "failed: checks");
  assert.equal(git(work, "rev-parse", "HEAD"), before);
  assert.equal(git(origin, "rev-parse", "main"), before);
});

test("leaves the checkout alone on a merge conflict", (t) => {
  const { upstream, work } = setup(t);
  commit(upstream, "a.txt", "theirs");
  commit(work, "a.txt", "mine");
  const before = git(work, "rev-parse", "HEAD");
  assert.equal(autoUpdate({ cwd: work, check: () => true, log: quiet }), "failed: conflict");
  assert.equal(git(work, "rev-parse", "HEAD"), before);
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("skips with uncommitted changes", (t) => {
  const { upstream, work } = setup(t);
  commit(upstream, "b.txt", "new");
  writeFileSync(join(work, "a.txt"), "editing");
  assert.equal(autoUpdate({ cwd: work, check: () => true, log: quiet }), "skipped: uncommitted changes");
});
