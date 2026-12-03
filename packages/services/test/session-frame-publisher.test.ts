import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import {
  ProjectRepository,
  SessionRepository,
  SessionRuntime,
} from "@vela/services/node";
import type { ConversationSnapshot } from "@vela/shared";
import { SessionFramePublisher } from "../src/session-frame-publisher.js";

test("单条损坏的历史记录保留显示位置，启动修复与后续对话仍可读取其余行", async () => {
  const database = await openDatabase(":memory:");
  try {
    const projects = new ProjectRepository(database.db, database.sqlite);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const project = projects.add({ rootPath: tmpdir() });
    const session = sessions.create({ projectId: project.id });
    const good = { rowId: 2, turnId: "turn-2", kind: "assistantText", text: "preserved", state: "complete", createdAt: 2 } as const;
    database.sqlite.prepare("INSERT INTO rows(session_id, row_id, turn_id, kind, payload, created_at) VALUES (?,1,'turn-1','toolCall','{',1)").run(session.id);
    sessions.appendRow(session.id, good);
    sessions.resetInterruptedStatuses();
    const placeholder = { kind: "unreadable", rowId: 1, turnId: "turn-1", sourceKind: "toolCall", createdAt: 1 };
    assert.deepEqual(sessions.readRowsRange(session.id, { limit: 1, beforeRowId: 2 }).rows, [placeholder]);
    assert.deepEqual(sessions.readTailRows(session.id, 2)[0], placeholder);
    assert.deepEqual(sessions.readRows(session.id), [good]);
  } finally {
    database.close();
  }
});

/**
 * 快照行的全序首行标记。
 *
 * ZCode `conversationWireSnapshot` 先对全部可见行取 firstRowId，再 slice 尾窗；
 * Vela 曾误用尾窗首行，导致客户端 `hasOlderRows` 恒 false、长会话无法向上加载。
 */
test("快照 firstRowId 是全会话首行，不是尾部窗口首行", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-frame-publisher-"));
  try {
    const database = await openDatabase(join(dir, "db.sqlite"));
    const projects = new ProjectRepository(database.db, database.sqlite);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const project = projects.add({ rootPath: join(dir, "workspace") });
    const session = sessions.create({
      projectId: project.id,
      model: { providerId: "mock", modelId: "mock-1" },
    });

    for (let index = 1; index <= 70; index += 1) {
      sessions.appendRow(session.id, {
        rowId: index,
        turnId: "turn-1",
        kind: "assistantText",
        createdAt: index,
        text: `line ${String(index)}`,
        state: "complete",
      });
    }

    const publisher = new SessionFramePublisher({
      sessions,
      snapshotInput: () => ({
        control: {
          phase: "idle",
          sessionEnded: false,
          canStop: false,
          stopState: "idle",
          stopTargetKind: "unknown",
          lastError: null,
        },
        usage: {
          contextWindow: null,
          cumulative: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
        pendingInteractions: [],
        inputRouting: { mode: "startNow" },
        queue: { items: [], autoDrain: true },
        todos: [],
        subagents: {
          revision: 0,
          childSessionIds: [],
          running: [],
          endedTotal: 0,
        },
      }),
    });

    const frame = publisher.buildSnapshot(session.id);
    assert.ok(frame);
    assert.equal(frame.payload.kind, "snapshot");
    if (frame.payload.kind !== "snapshot") return;
    assert.equal(frame.payload.rows.window.length, 60);
    assert.equal(frame.payload.rows.totalCount, 70);
    assert.equal(frame.payload.rows.firstRowId, 1);
    assert.equal(frame.payload.rows.window[0]?.rowId, 11);
    assert.notEqual(
      frame.payload.rows.firstRowId,
      frame.payload.rows.window[0]?.rowId,
    );
    database.sqlite.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("重新订阅保留活动子代理，冷启动从历史恢复且不推进帧序号", async () => {
  const database = await openDatabase(":memory:");
  const projects = new ProjectRepository(database.db, database.sqlite);
  const sessions = new SessionRepository(database.db, database.sqlite);
  const project = projects.add({ rootPath: tmpdir() });
  const parent = sessions.create({ projectId: project.id });
  const child = sessions.create({
    projectId: project.id,
    parentSessionId: parent.id,
    sessionKind: "subagent_child",
    title: "检查入口",
  });
  const deps = {
    projects,
    sessions,
    resolveProviderConfig: () => null,
    createProvider: () => {
      throw new Error("unexpected model call");
    },
  };
  const readSnapshot = (runtime: SessionRuntime): ConversationSnapshot => {
    const snapshots: ConversationSnapshot[] = [];
    const subscription = runtime.onDidEmitFrame(parent.id)((frame) => {
      if (frame.payload.kind === "snapshot") snapshots.push(frame.payload);
    });
    subscription.dispose();
    assert.ok(snapshots[0]);
    return snapshots[0];
  };
  let runtime = new SessionRuntime(deps);
  try {
    assert.deepEqual(readSnapshot(runtime).subagents?.childSessionIds, []);
    runtime.recordSubagentRow({
      parentSessionId: parent.id,
      parentToolCallId: "call_1",
      subagentType: "Explore",
      status: "running",
      summaryText: "检查入口",
      childSessionId: child.id,
      startedAt: 100,
      stopControl: { taskId: "task_1", executionId: "exec_1" },
    });
    const live = readSnapshot(runtime);
    assert.ok(live.subagents);
    assert.equal(live.subagents.running[0]?.childSessionId, child.id);
    assert.equal(live.subagents.running[0]?.stopControl?.executionId, "exec_1");

    runtime.dispose();
    runtime = new SessionRuntime(deps);
    const restored = readSnapshot(runtime);
    assert.equal(restored.seq, live.seq);
    assert.ok(restored.subagents);
    assert.deepEqual(restored.subagents.childSessionIds, [child.id]);
    assert.deepEqual(restored.subagents.running, []);
    assert.equal(restored.subagents.endedTotal, 1);
    assert.deepEqual(restored.subagents.ended?.[0], {
      childSessionId: child.id,
      toolCallId: "call_1",
      subagentType: "Explore",
      title: "检查入口",
      summary: "检查入口",
      status: "cancelled",
      startedAt: 100,
      endedAt: 100,
    });
  } finally {
    runtime.dispose();
    database.close();
  }
});
