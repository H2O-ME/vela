import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  countLineChanges,
  TurnFileChangeTracker,
} from "../src/session-file-changes.js";
import {
  applyTurnFileRewind,
  previewTurnFileRewind,
  type StoredTurnFileCheckpoint,
} from "../src/session-file-rewind.js";

/**
 * 文件变更与撤销（照 ZCode checkpoint / file-rewind 的语义）：
 * 同一文件多次写入取首次 before，撤销前必须证明磁盘内容仍等于 after。
 */

let root = "";

before(async () => {
  root = await mkdtemp(join(tmpdir(), "vela-rewind-"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("行数统计：新建、修改、删除", () => {
  assert.deepEqual(countLineChanges(null, "a\nb\n"), {
    additions: 2,
    deletions: 0,
  });
  assert.deepEqual(countLineChanges("a\nb\n", "a\nc\n"), {
    additions: 1,
    deletions: 1,
  });
  assert.deepEqual(countLineChanges("a\nb\nc\n", "a\nc\n"), {
    additions: 0,
    deletions: 1,
  });
  assert.deepEqual(countLineChanges("", ""), { additions: 0, deletions: 0 });
});

test("同一文件多次写入保留首次 before，聚合值取净变化", () => {
  const tracker = new TurnFileChangeTracker();
  tracker.record({ relativePath: "src/a.ts", before: "one\n", after: "two\n" });
  tracker.record({
    relativePath: "src/a.ts",
    before: "two\n",
    after: "two\nthree\n",
  });
  tracker.record({ relativePath: "src/b.ts", before: null, after: "new\n" });

  const [a, b] = tracker.list();
  assert.equal(a!.beforeContent, "one\n");
  assert.equal(a!.afterContent, "two\nthree\n");
  assert.equal(a!.additions, 2);
  assert.equal(a!.deletions, 1);
  assert.equal(b!.beforeContent, null);

  assert.deepEqual(tracker.summary(), {
    additions: 3,
    deletions: 1,
    files: 2,
    state: "active",
  });
});

function checkpoint(
  input: Partial<StoredTurnFileCheckpoint> & { relativePath: string },
) {
  return {
    beforeContent: null,
    afterContent: null,
    additions: 0,
    deletions: 0,
    sequence: 0,
    revertedAt: null,
    ...input,
  } satisfies StoredTurnFileCheckpoint;
}

test("预检：文件内容与 after 不一致时拒绝", async () => {
  await writeFile(join(root, "changed.txt"), "external edit", "utf8");
  const preview = await previewTurnFileRewind(root, [
    checkpoint({
      relativePath: "changed.txt",
      beforeContent: "old",
      afterContent: "expected",
      additions: 1,
      deletions: 1,
    }),
  ]);
  assert.equal(preview.canApply, false);
  assert.deepEqual(preview.unsafe, [
    { relativePath: "changed.txt", reason: "externalModified" },
  ]);
});

test("预检：文件缺失单独报告", async () => {
  const preview = await previewTurnFileRewind(root, [
    checkpoint({
      relativePath: "missing.txt",
      beforeContent: "old",
      afterContent: "new",
    }),
  ]);
  assert.equal(preview.canApply, false);
  assert.deepEqual(preview.unsafe, [
    { relativePath: "missing.txt", reason: "fileMissing" },
  ]);
});

test("撤销：还原旧内容并删除本轮新建的文件", async () => {
  await writeFile(join(root, "existing.txt"), "new content\n", "utf8");
  await writeFile(join(root, "created.txt"), "created\n", "utf8");

  const entries = [
    checkpoint({
      relativePath: "existing.txt",
      beforeContent: "old content\n",
      afterContent: "new content\n",
      additions: 1,
      deletions: 1,
      sequence: 0,
    }),
    checkpoint({
      relativePath: "created.txt",
      beforeContent: null,
      afterContent: "created\n",
      additions: 1,
      sequence: 1,
    }),
  ];

  const result = await applyTurnFileRewind(root, entries);
  assert.equal(result.applied, true);
  assert.equal(
    await readFile(join(root, "existing.txt"), "utf8"),
    "old content\n",
  );
  await assert.rejects(readFile(join(root, "created.txt"), "utf8"));
});

test("越界路径不进入可撤销集合", async () => {
  const preview = await previewTurnFileRewind(root, [
    checkpoint({
      relativePath: "../outside.txt",
      beforeContent: "a",
      afterContent: "b",
    }),
  ]);
  assert.equal(preview.canApply, false);
  assert.equal(preview.unsafe[0]!.reason, "externalModified");
});
