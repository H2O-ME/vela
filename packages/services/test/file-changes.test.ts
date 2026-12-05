import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { renameSync, writeFileSync } from "node:fs";
import { mkdtemp, open, readFile, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  countLineChanges,
  nextCheckpoint,
} from "../src/session-file-changes.js";
import { migrate, migrations, openDatabase } from "@vela/db";
import { ProjectRepository, SessionRepository } from "@vela/services/node";
import { SessionFileChangeService } from "../src/session-file-change-service.js";
import { SessionFramePublisher } from "../src/session-frame-publisher.js";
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

test("0009 旧库可以升级，历史已确认检查点内容与撤销权限保留", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    const next = migrations.findIndex((migration) => migration.id === "0010_file_write_intents");
    assert.ok(next > 0);
    await migrate(sqlite, migrations.slice(0, next));
    sqlite.prepare("INSERT INTO turn_file_checkpoints VALUES (?,?,?,?,?,?,?,?,?)")
      .run("s", "t", "a.txt", "before", "after", 1, 1, 0, null);
    const result = await migrate(sqlite);
    assert.ok(result.applied.includes("0010_file_write_intents"));
    const row = sqlite.prepare("SELECT before_content, after_content, uncertain FROM turn_file_checkpoints").get();
    assert.deepEqual({ ...row }, { before_content: "before", after_content: "after", uncertain: 0 });
  } finally {
    sqlite.close();
  }
});

before(async () => {
  root = await mkdtemp(join(tmpdir(), "vela-rewind-"));
});

test("0010 历史检查点升级后保留原判定，不为旧文件推断撤销进度", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    const next = migrations.findIndex((migration) => migration.id === "0011_file_rewind_progress");
    assert.ok(next > 0);
    await migrate(sqlite, migrations.slice(0, next));
    const insert = sqlite.prepare(`INSERT INTO turn_file_checkpoints
      (session_id,turn_id,relative_path,before_content,after_content,additions,deletions,sequence,reverted_at,uncertain)
      VALUES ('session','turn',?,'before','after',1,1,0,?,?)`);
    insert.run("active", null, 0);
    insert.run("done", 5, 0);
    insert.run("uncertain", null, 1);
    await migrate(sqlite);
    const rows = sqlite.prepare("SELECT relative_path, reverted_at, uncertain, rewind_stage, rewind_identity FROM turn_file_checkpoints ORDER BY relative_path").all();
    assert.deepEqual(rows.map(row => Object.values(row)), [
      ["active", null, 0, null, null], ["done", 5, 0, null, null], ["uncertain", null, 1, null, null],
    ]);
  } finally {
    sqlite.close();
  }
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

test("同轮写入保留首次旧内容，用户中间的修改成为新的撤销基线", () => {
  const path = "src/a.ts";
  const a = nextCheckpoint({ relativePath: path, before: "one\n", after: "two\n" }, undefined, 0)!;
  const b = nextCheckpoint({ relativePath: path, before: "two\n", after: "two\nthree\n" }, a, 1)!;
  assert.equal(b.beforeContent, "one\n");
  assert.equal(b.sequence, 0);
  assert.equal(b.additions, 2);
  assert.equal(b.deletions, 1);
  assert.equal(nextCheckpoint({ relativePath: path, before: b.afterContent, after: "one\n" }, b, 2), null);
  const c = nextCheckpoint({ relativePath: path, before: "human", after: "next" }, b, 2)!;
  assert.equal(c.beforeContent, "human");
  assert.deepEqual(countLineChanges("a\nb\n", "b\na\n"), { additions: 1, deletions: 1 });
  assert.deepEqual(countLineChanges("---\n", "+++\n"), { additions: 1, deletions: 1 });
});

test("重启后核对实际字节，保留已写入和不确定的检查点，不重放写入", async () => {
  const dir = await mkdtemp(join(root, "recover-"));
  const dbPath = join(dir, "state.sqlite");
  let db = await openDatabase(dbPath);
  try {
    const projects = new ProjectRepository(db.db, db.sqlite);
    const sessions = new SessionRepository(db.db, db.sqlite);
    const project = projects.add({ rootPath: dir });
    const session = sessions.create({ projectId: project.id });
    const turnId = "interrupted";
    sessions.appendRow(session.id, {
      rowId: 1, turnId, kind: "turnHeader", origin: "userInput", startedAt: 1, state: "running", createdAt: 1,
    });
    const create = (relativePath: string) => ({ relativePath, before: null, after: "from agent" });
    sessions.fileCheckpoints.prepare(session.id, turnId, create("done.txt"));
    await writeFile(join(dir, "done.txt"), "from agent");
    sessions.fileCheckpoints.prepare(session.id, turnId, create("untouched.txt"));
    sessions.fileCheckpoints.prepare(session.id, turnId, create("uncertain.txt"));
    await writeFile(join(dir, "uncertain.txt"), "user changes");

    db.close();
    db = await openDatabase(dbPath);
    const reopened = new SessionRepository(db.db, db.sqlite);
    await reopened.fileCheckpoints.recoverInterruptedWrites();
    reopened.resetInterruptedStatuses();
    await reopened.fileCheckpoints.recoverInterruptedWrites();
    const entries = reopened.fileCheckpoints.read(session.id, turnId);
    assert.equal(entries.length, 2);
    const header = reopened.readRows(session.id)[0];
    assert.ok(header?.kind === "turnHeader");
    assert.equal(header.state, "completedInterrupted");
    assert.equal(header.fileChanges?.files, 2);
    const preview = await previewTurnFileRewind(dir, entries);
    assert.deepEqual(preview.items.map((item) => item.relativePath), ["done.txt"]);
    assert.deepEqual(preview.unsafe, [{ relativePath: "uncertain.txt", reason: "uncertainWrite" }]);
    assert.equal((await applyTurnFileRewind(dir, entries)).applied, false);
    assert.equal(await readFile(join(dir, "uncertain.txt"), "utf8"), "user changes");
    await assert.rejects(readFile(join(dir, "untouched.txt")), { code: "ENOENT" });
  } finally {
    db.close();
  }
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

test("两个同时发起的撤销只落地一次", async () => {
  const file = "concurrent.txt";
  await writeFile(join(root, file), "after");
  const entries = [checkpoint({ relativePath: file, beforeContent: "before", afterContent: "after" })];
  const results = await Promise.allSettled([applyTurnFileRewind(root, entries), applyTurnFileRewind(root, entries)]);
  assert.equal(results.filter((r) => r.status === "fulfilled" && r.value.applied).length, 1);
  assert.equal(await readFile(join(root, file), "utf8"), "before");
});

test("补偿时即使同名新文件内容相同，也保留替换的文件", async () => {
  const file = "replaced.txt";
  const path = join(root, file);
  await writeFile(path, "after");
  const entries = [checkpoint({ relativePath: file, beforeContent: "before", afterContent: "after" })];
  const result = await applyTurnFileRewind(root, entries, () => {
    renameSync(path, path + ".original");
    writeFileSync(path, "before");
    throw new Error("commit interrupted");
  });
  assert.equal(result.applied, false);
  assert.deepEqual(result.unsafe, [{ relativePath: file, reason: "uncertainWrite" }]);
  assert.equal(await readFile(path, "utf8"), "before");
});

test("撤销落库失败时恢复磁盘和检查点，部分写失败持久化待核对状态", async (t) => {
  const dir = await mkdtemp(join(root, "undo-commit-"));
  const db = await openDatabase(join(dir, "state.sqlite"));
  try {
    const projects = new ProjectRepository(db.db, db.sqlite);
    const sessions = new SessionRepository(db.db, db.sqlite);
    const session = sessions.create({ projectId: projects.add({ rootPath: dir }).id });
    const turnId = "completed";
    sessions.appendRow(session.id, {
      rowId: 1, turnId, kind: "turnHeader", origin: "userInput", startedAt: 1, state: "completedSuccess", createdAt: 1,
    });
    const file = "changed.txt";
    const path = join(dir, file);
    const change = { relativePath: file, before: "old", after: "longer new content" };
    await writeFile(path, change.after);
    sessions.fileCheckpoints.settle(session.id, turnId, change, "applied");
    const frames = new SessionFramePublisher({ sessions, snapshotInput: () => { throw new Error("no subscribers"); } });
    const service = new SessionFileChangeService(sessions, projects, frames);
    db.sqlite.exec("CREATE TRIGGER fail_rewind BEFORE UPDATE ON rows BEGIN SELECT RAISE(ABORT, 'test write failure'); END");
    await assert.rejects(service.rewindFiles(session.id, turnId), /test write failure/);
    assert.equal(await readFile(path, "utf8"), change.after);
    const header = sessions.readRows(session.id)[0];
    assert.ok(header?.kind === "turnHeader" && header.fileChanges?.state === "active");
    assert.equal(sessions.fileCheckpoints.read(session.id, turnId)[0]?.revertedAt, null);
    db.sqlite.exec("DROP TRIGGER fail_rewind");

    const probe = await open(path, "r");
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const fault = t.mock.method(prototype, "truncate", async () => { throw new Error("disk full"); }, { times: 1 });
    const result = await service.rewindFiles(session.id, turnId);
    fault.mock.restore();
    assert.equal(result.applied, false);
    assert.deepEqual(result.unsafe, [{ relativePath: file, reason: "uncertainWrite" }]);
    assert.equal(await readFile(path, "utf8"), "old" + change.after.slice(3));
    assert.equal(service.fileChangesFor(session.id, turnId)[0]?.uncertain, true);
    await writeFile(path, change.after);
    assert.equal((await service.previewFileRewind(session.id, turnId)).canApply, false);
  } finally {
    db.close();
  }
});
