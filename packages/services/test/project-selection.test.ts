import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import { ProjectRepository, SessionRepository } from "@vela/services/node";

/**
 * 工作区落位记录的仓储回归（临时库，不碰真实数据）。
 *
 * 覆盖：冷启恢复上次落位（项目 + 会话 / 纯草稿）、失效会话降级为同项目草稿、
 * 跨项目会话与已删会话拒绝写入、坏 JSON 按缺席处理。UI 侧恢复与
 * “目录刷新不抢选择”由 packages/ui 的导航测试覆盖。
 */
const dir = mkdtempSync(join(tmpdir(), "vela-project-selection-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

test("落位记录往返：项目+有效会话、纯草稿、无记录", async () => {
  const database = await openDatabase(join(dir, "selection.db"));
  try {
    const projects = new ProjectRepository(database.db, database.sqlite);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const projectA = projects.add({ rootPath: join(dir, "alpha") });
    const projectB = projects.add({ rootPath: join(dir, "beta") });
    const sessionA = sessions.create({ projectId: projectA.id });

    assert.equal(projects.readLastSelection(), null);

    projects.writeLastSelection({ projectId: projectB.id, sessionId: null });
    assert.deepEqual(projects.readLastSelection(), { projectId: projectB.id, sessionId: null });

    projects.writeLastSelection({ projectId: projectA.id, sessionId: sessionA.id });
    assert.deepEqual(projects.readLastSelection(), {
      projectId: projectA.id,
      sessionId: sessionA.id,
    });
  } finally {
    database.close();
  }
});

test("落位校验：跨项目会话、不存在项目/会话拒绝写入", async () => {
  const database = await openDatabase(join(dir, "validation.db"));
  try {
    const projects = new ProjectRepository(database.db, database.sqlite);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const projectA = projects.add({ rootPath: join(dir, "a2") });
    const projectB = projects.add({ rootPath: join(dir, "b2") });
    const sessionB = sessions.create({ projectId: projectB.id });

    assert.throws(
      () => projects.writeLastSelection({ projectId: projectA.id, sessionId: sessionB.id }),
      /session\.not-found/,
    );
    assert.throws(
      () => projects.writeLastSelection({ projectId: projectA.id, sessionId: "ses_missing" }),
      /session\.not-found/,
    );
    assert.throws(
      () => projects.writeLastSelection({ projectId: "prj_missing", sessionId: null }),
      /project\.not-found/,
    );
  } finally {
    database.close();
  }
});

test("落位恢复降级：已归档会话回同项目草稿，项目已删回缺席，坏 JSON 按缺席", async () => {
  const database = await openDatabase(join(dir, "degrade.db"));
  try {
    const projects = new ProjectRepository(database.db, database.sqlite);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const projectA = projects.add({ rootPath: join(dir, "a3") });
    const sessionA = sessions.create({ projectId: projectA.id });

    // 落位到该会话后归档：恢复时只认项目、会话位丢弃。
    projects.writeLastSelection({ projectId: projectA.id, sessionId: sessionA.id });
    sessions.patch(sessionA.id, { archived: true });
    assert.deepEqual(projects.readLastSelection(), {
      projectId: projectA.id,
      sessionId: null,
    });

    // 项目软删除后：整条落位失效（启动恢复改走最近打开兜底）。
    const projectB = projects.add({ rootPath: join(dir, "b3") });
    projects.writeLastSelection({ projectId: projectB.id, sessionId: null });
    projects.softDelete(projectB.id);
    assert.equal(projects.readLastSelection(), null);

    // 坏 JSON / 形状错误按缺席，不让启动恢复崩溃。
    database.sqlite
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run("lastProjectSelection", "{broken", 1);
    assert.equal(projects.readLastSelection(), null);
    database.sqlite
      .prepare("UPDATE settings SET value = ? WHERE key = ?")
      .run(JSON.stringify({ projectId: 42 }), "lastProjectSelection");
    assert.equal(projects.readLastSelection(), null);
  } finally {
    database.close();
  }
});

test("落位读取：落位会话被删除后降级为同项目草稿", async () => {
  const database = await openDatabase(join(dir, "session-removed.db"));
  try {
    const projects = new ProjectRepository(database.db, database.sqlite);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const projectA = projects.add({ rootPath: join(dir, "a4") });
    const sessionA = sessions.create({ projectId: projectA.id });

    projects.writeLastSelection({ projectId: projectA.id, sessionId: sessionA.id });
    sessions.remove(sessionA.id);
    assert.deepEqual(projects.readLastSelection(), {
      projectId: projectA.id,
      sessionId: null,
    });
  } finally {
    database.close();
  }
});
