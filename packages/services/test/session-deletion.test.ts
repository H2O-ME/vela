import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import {
  ProjectRepository,
  SessionRepository,
  SessionService,
} from "@vela/services/node";
import type { SessionChange } from "@vela/shared";

/**
 * 会话删除的两级语义（照 ZCode：软删除 + 归档后带 revision 的永久删除）。
 *
 * - `remove` = ZCode `deleteTask` 的"列表不可见"：行与历史保留，事件只发一次；
 * - `previewDeletion` = ZCode `previewArchivedTaskDeletion` 的 Vela 子集：
 *   不抛错，blockedReason 表达不可删除的原因；
 * - `permanentlyDelete` = ZCode `permanentlyDeleteArchivedTask`：revision
 *   不一致拒绝（session.changed），只有已归档会话能删，rows 级联清空。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-delete-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  service: SessionService;
  sessions: SessionRepository;
  sqlite: import("node:sqlite").DatabaseSync;
  sessionId: string;
  changes: SessionChange[];
  dispose(): void;
}

async function createFixture(): Promise<Fixture> {
  const unique = randomUUID();
  const database = await openDatabase(join(dir, "db-" + unique + ".sqlite"));
  mkdirSync(join(dir, "ws-" + unique), { recursive: true });
  const projects = new ProjectRepository(database.db, database.sqlite);
  const sessions = new SessionRepository(database.db, database.sqlite);
  const project = projects.add({ rootPath: join(dir, "ws-" + unique) });
  const session = sessions.create({ projectId: project.id });
  const service = new SessionService(sessions);

  const changes: SessionChange[] = [];
  const subscription = sessions.onDidChange((change) => changes.push(change));
  return {
    service,
    sessions,
    sqlite: database.sqlite,
    sessionId: session.id,
    changes,
    dispose: () => {
      subscription.dispose();
      database.close();
    },
  };
}

/** 直接插行 + 手动 bump seq：仓储层测试不关心行 payload 的合法性。 */
function appendRawRow(fixture: Fixture, rowId: number): void {
  fixture.sqlite
    .prepare(
      "INSERT INTO rows (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?,?,?,?,?,?)",
    )
    .run(fixture.sessionId, rowId, "turn-1", "assistantText", "{}", Date.now());
  fixture.sqlite
    .prepare("UPDATE sessions SET seq = seq + 1 WHERE id = ?")
    .run(fixture.sessionId);
}

test("remove 是软删除：列表不再返回，行保留在库里，重复删除不发第二次事件", async () => {
  const fixture = await createFixture();
  try {
    appendRawRow(fixture, 1);
    await fixture.service.remove({ sessionId: fixture.sessionId });

    assert.equal(
      (await fixture.service.list({ includeArchived: true })).length,
      0,
      "软删除后任何列表都不可见",
    );
    const rows = fixture.sqlite
      .prepare("SELECT COUNT(*) AS total FROM rows WHERE session_id = ?")
      .get(fixture.sessionId);
    assert.equal(rows?.total, 1, "行与历史保留（真正的 DELETE 只在 purge）");

    const before = fixture.changes.length;
    await fixture.service.remove({ sessionId: fixture.sessionId });
    assert.equal(fixture.changes.length, before, "重复删除幂等，不再发事件");
  } finally {
    fixture.dispose();
  }
});

test("previewDeletion：未归档给 not-archived，已归档返回 revision 与行数", async () => {
  const fixture = await createFixture();
  try {
    appendRawRow(fixture, 1);
    appendRawRow(fixture, 2);

    const beforeArchive = await fixture.service.previewDeletion({
      sessionId: fixture.sessionId,
    });
    assert.equal(beforeArchive.blockedReason, "not-archived");
    assert.equal(beforeArchive.rowCount, 2);

    fixture.sessions.patch(fixture.sessionId, { archived: true });
    const preview = await fixture.service.previewDeletion({
      sessionId: fixture.sessionId,
    });
    assert.equal(preview.blockedReason, undefined);
    assert.equal(preview.revision, "2", "revision 与 seq 同源");
    assert.equal(preview.rowCount, 2);

    const missing = await fixture.service.previewDeletion({
      sessionId: "ses_missing",
    });
    assert.equal(missing.blockedReason, "not-found");
  } finally {
    fixture.dispose();
  }
});

test("permanentlyDelete：revision 过期拒绝，匹配后清空行与 checkpoint", async () => {
  const fixture = await createFixture();
  try {
    fixture.sessions.patch(fixture.sessionId, { archived: true });
    const preview = await fixture.service.previewDeletion({
      sessionId: fixture.sessionId,
    });

    appendRawRow(fixture, 1);
    await assert.rejects(
      () =>
        fixture.service.permanentlyDelete({
          sessionId: fixture.sessionId,
          revision: preview.revision,
          operationId: randomUUID(),
        }),
      /session\.changed/,
      "预检后来了新行：revision 过期必须拒绝",
    );

    const refreshed = await fixture.service.previewDeletion({
      sessionId: fixture.sessionId,
    });
    await fixture.service.permanentlyDelete({
      sessionId: fixture.sessionId,
      revision: refreshed.revision,
      operationId: randomUUID(),
    });

    const sessionRows = fixture.sqlite
      .prepare("SELECT COUNT(*) AS total FROM rows WHERE session_id = ?")
      .get(fixture.sessionId);
    assert.equal(sessionRows?.total, 0, "rows 级联清空");
    const deleted = fixture.sqlite
      .prepare("SELECT COUNT(*) AS total FROM sessions WHERE id = ?")
      .get(fixture.sessionId);
    assert.equal(deleted?.total, 0, "会话行真正删除");
    assert.ok(
      fixture.changes.some(
        (change) =>
          change.kind === "removed" && change.sessionId === fixture.sessionId,
      ),
    );
  } finally {
    fixture.dispose();
  }
});

test("permanentlyDelete：未归档拒绝、参数缺失拒绝", async () => {
  const fixture = await createFixture();
  try {
    appendRawRow(fixture, 1);
    await assert.rejects(
      () =>
        fixture.service.permanentlyDelete({
          sessionId: fixture.sessionId,
          revision: "1",
          operationId: randomUUID(),
        }),
      /session\.not-archived/,
      "永久删除只针对已归档会话（ZCode 同款前置条件）",
    );

    fixture.sessions.patch(fixture.sessionId, { archived: true });
    await assert.rejects(
      () =>
        fixture.service.permanentlyDelete({
          sessionId: fixture.sessionId,
          revision: "1",
          operationId: " ",
        }),
      /session\.invalid-deletion-request/,
      "operationId / revision 必须非空（ZCode 契约要求）",
    );
  } finally {
    fixture.dispose();
  }
});
