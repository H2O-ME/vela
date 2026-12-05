import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GitService } from "../src/git-service.js";

test("status and diff use the opened folder and a selected new file has a literal, focused patch", async (t) => {
  const repo = mkdtempSync(join(tmpdir(), "vela-git-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const folder = join(repo, "project A");
  mkdirSync(folder);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, windowsHide: true });
  git("init", "--quiet");
  writeFileSync(join(folder, "tracked.txt"), "before\n");
  writeFileSync(join(repo, "sibling.txt"), "before\n");
  git("add", "--", ".");
  writeFileSync(join(folder, "tracked.txt"), "inside-change\n");
  writeFileSync(join(repo, "sibling.txt"), "sibling-change\n");
  writeFileSync(join(folder, "new[1].txt"), "selected-new-file\n");
  writeFileSync(join(folder, "new1.txt"), "other-new-file\n");

  const service = new GitService();
  const status = await service.status(folder);
  assert.equal(status.isRepository, true);
  assert.deepEqual(status.files.map((entry) => entry.path).sort(), ["new1.txt", "new[1].txt", "tracked.txt"]);
  const all = (await service.diff(folder)).patch;
  assert.match(all, /inside-change/);
  assert.match(all, /selected-new-file/);
  assert.doesNotMatch(all, /sibling-change/);
  const selected = (await service.diff(folder, "new[1].txt")).patch;
  assert.match(selected, /selected-new-file/);
  assert.doesNotMatch(selected, /other-new-file|inside-change|sibling-change/);
});
