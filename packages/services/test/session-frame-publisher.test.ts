import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import { ProjectRepository, SessionRepository } from "@vela/services/node";
import { SessionFramePublisher } from "../src/session-frame-publisher.js";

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
