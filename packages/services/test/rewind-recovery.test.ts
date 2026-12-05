import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import { createLoopbackPair } from "@vela/rpc";
import { createHost, ProjectRepository, SessionRepository } from "@vela/services/node";

const turnId = "rewind-turn";
const worker = fileURLToPath(new URL("./fixtures/interrupt-rewind.ts", import.meta.url));

// fixture 通过 stdin 收作业参数：命令行只留可执行文件与入口参数，
// 会话身份由 fixture 自己从 profile 库里解析。
async function interrupt(profile: string, sessionId: string, file: string, resume = false) {
  const workerArgs = ["--import", "tsx", worker];
  const job = JSON.stringify({ profile, sessionId, turnId, target: file, mode: resume ? "continue" : "start" });
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, workerArgs, { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
    child.once("error", reject);
    child.once("close", (code) => {
      try { assert.equal(code, 73, stderr); resolve(); } catch (error) { reject(error); }
    });
    child.stdin.end(job);
  });
}

async function setup(files: string[]) {
  const profile = await mkdtemp(join(tmpdir(), "vela-rewind-recovery-"));
  const root = join(profile, "project");
  await mkdir(root);
  const db = await openDatabase(join(profile, "vela.db"));
  try {
    const projects = new ProjectRepository(db.db, db.sqlite);
    const sessions = new SessionRepository(db.db, db.sqlite);
    const session = sessions.create({ projectId: projects.add({ rootPath: root }).id });
    sessions.appendRow(session.id, {
      rowId: 1, turnId, kind: "turnHeader", origin: "userInput", startedAt: 1, state: "completedSuccess", createdAt: 1,
    });
    for (const file of [...files].reverse()) {
      await writeFile(join(root, file), "new-" + file);
      sessions.fileCheckpoints.settle(session.id, turnId, { relativePath: file, before: "old-" + file, after: "new-" + file }, "applied");
    }
    return { profile, root, params: { sessionId: session.id, turnId },
      start: () => createHost(createLoopbackPair()[1], { userDataDir: profile, homeDirectory: profile, platform: "test", version: "test" }) };
  } finally { db.close(); }
}

test("两次真实进程中断后只读核对，继续只处理尚未还原且身份未变的文件", async () => {
  const { profile, root, start, params } = await setup(["a", "b", "c", "d"]);
  try {
    await interrupt(profile, params.sessionId, "a");
    const modified = await stat(join(root, "a"), { bigint: true });
    let revision: number | undefined;
    for (let i = 0; i < 2; i++) {
      const host = await start();
      try {
        const service = host.services.sessionService;
        const header = (await service.rows({ sessionId: params.sessionId }))[0];
        assert.ok(header?.kind === "turnHeader" && header.fileChanges?.state === "interrupted");
        if (i === 0) revision = header.fileChanges.rewindRevision;
        else assert.equal(header.fileChanges.rewindRevision, revision);
        const preview = await service.previewFileRewind(params);
        assert.deepEqual(preview.restored?.map(item => item.relativePath), ["a"]);
        assert.equal(preview.items.length, 3);
        assert.equal((await service.rewindFiles(params)).applied, false);
        assert.equal(await readFile(join(root, "b"), "utf8"), "new-b");
        assert.equal((await stat(join(root, "a"), { bigint: true })).mtimeNs, modified.mtimeNs);
      } finally { await host.dispose(); }
    }
    await interrupt(profile, params.sessionId, "b", true);
    const host = await start();
    try {
      const service = host.services.sessionService;
      assert.equal((await service.previewFileRewind(params)).restored?.length, 2);
      // 用户在预览打开后用同样字节的新文件替换了 C。其内容必须保留，D 仍可继续。
      await rename(join(root, "c"), join(root, "c.original"));
      await writeFile(join(root, "c"), "new-c");
      const both = await Promise.allSettled([
        service.rewindFiles({ ...params, resume: true }), service.rewindFiles({ ...params, resume: true }),
      ]);
      assert.equal(both.filter(result => result.status === "rejected" && /session.busy/.test(String(result.reason))).length, 1);
      const result = both.find(item => item.status === "fulfilled")?.value;
      assert.ok(result && !result.applied && !result.canApply);
      assert.deepEqual(result.unsafe, [{ relativePath: "c", reason: "uncertainWrite" }]);
      assert.equal((await service.fileChanges(params)).filter(item => item.rewindState === "restored").length, 3);
      assert.equal(await readFile(join(root, "c"), "utf8"), "new-c");
      assert.equal(await readFile(join(root, "d"), "utf8"), "old-d");
    } finally { await host.dispose(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
});

test("全部剩余文件确认继续后完成，迟到的重复确认不再写磁盘", async () => {
  const { profile, root, start, params } = await setup(["a","b"]);
  try {
    await interrupt(profile, params.sessionId, "a");
    const host = await start();
    try {
      const service = host.services.sessionService;
      assert.equal((await service.rewindFiles({ ...params, resume: true })).applied, true);
      const header = (await service.rows({ sessionId: params.sessionId }))[0];
      assert.ok(header?.kind === "turnHeader" && header.fileChanges?.state === "reverted");
      await writeFile(join(root, "b"), "later");
      await service.rewindFiles({ ...params, resume: true });
      assert.equal(await readFile(join(root, "b"), "utf8"), "later");
    } finally { await host.dispose(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
});
