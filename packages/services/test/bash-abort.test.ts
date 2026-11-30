import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import type { ConversationFrame, ConversationRowOf } from "@vela/shared";
import {
  ProjectRepository,
  SessionRepository,
  SessionRuntime,
} from "@vela/services/node";
import type { ModelProvider, StreamEvent } from "@vela/agent-core";

/**
 * 回归：长工具执行中停止必须立刻生效。
 *
 * 用户报告的 bug 是"运行长命令时点停止没反应，必须等命令跑完"。
 * 本用例用真实 Bash 子进程（sleep 风格的 ping）复现同一场景：
 * - 授予许可、工具真正开始执行；
 * - 调 `runtime.cancel()`；
 * - 断言 turn 在有限时间内结束，且工具行是 cancelled 而不是 success。
 *
 * 若中止信号没有传到工具（或工具没有 kill 子进程），用例会超时失败。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-abort-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

/** 约 12 秒的 ping：足够长，确保停止发生在命令执行中途。 */
const SLOW_COMMAND =
  process.platform === "win32"
    ? "ping -n 12 127.0.0.1"
    : "sleep 12 && echo done";

test("stop during a long Bash tool call settles promptly as interrupted", async () => {
  const unique = randomUUID();
  const database = await openDatabase(join(dir, "db-" + unique + ".sqlite"));
  const projects = new ProjectRepository(database.db, database.sqlite);
  const sessions = new SessionRepository(database.db, database.sqlite);
  const projectRoot = join(dir, "ws-" + unique);
  mkdirSync(projectRoot, { recursive: true });
  const project = projects.add({ rootPath: projectRoot });
  const session = sessions.create({
    projectId: project.id,
    model: { providerId: "mock", modelId: "mock-1" },
  });

  const rounds: StreamEvent[][] = [
    [
      { type: "toolCall.start", toolCallId: "call_bash", toolName: "Bash" },
      {
        type: "toolCall.input",
        toolCallId: "call_bash",
        input: { command: SLOW_COMMAND, description: "slow command" },
      },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ];
  let roundIndex = 0;
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(): AsyncIterable<StreamEvent> {
      const round = rounds[roundIndex] ?? rounds[rounds.length - 1]!;
      roundIndex += 1;
      for (const event of round) yield event;
    },
  };

  const runtime = new SessionRuntime({
    sessions,
    projects,
    createProvider: () => provider,
    resolveProviderConfig: () => ({
      baseUrl: null,
      apiKey: null,
      kind: "mock",
    }),
  });

  const frames: ConversationFrame[] = [];
  const subscription = runtime.onDidEmitFrame(session.id)((frame) =>
    frames.push(frame),
  );

  try {
    const turn = runtime.startTurn(session.id, "run a slow command");

    // 等权限请求挂起再放行（Bash 必然询问）。
    await waitForFrames(frames, () => latestPending(frames).length > 0);
    const pending = latestPending(frames)[0];
    assert.ok(pending, "permission interaction must be pushed");
    runtime.respondPermission(session.id, pending.interactionId, "allow");

    // 等工具行进入 running：确认命令真的开始执行，而不是还在授权前。
    await waitForFrames(
      frames,
      () => latestToolStatus(frames) === "running",
      10_000,
    );

    const stopStartedAt = Date.now();
    runtime.cancel(session.id);
    await turn;
    const stopElapsedMs = Date.now() - stopStartedAt;

    // 12 秒的命令若中止无效，这里必然超过 5 秒；留足余量覆盖 Windows
    // taskkill 的宽限期，但仍远小于命令本身的时长。
    assert.ok(
      stopElapsedMs < 5_000,
      "stop must take effect promptly, took " + String(stopElapsedMs) + "ms",
    );

    let snapshot: ConversationFrame["payload"] | null = null;
    const probe = runtime.onDidEmitFrame(session.id)((frame) => {
      if (frame.payload.kind === "snapshot") snapshot = frame.payload;
    });
    probe.dispose();
    assert.ok(snapshot && snapshot.kind === "snapshot");
    assert.equal(snapshot.control.phase, "completedInterrupted");

    const toolRow = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"toolCall"> => row.kind === "toolCall",
    );
    assert.ok(toolRow, "tool row must be persisted");
    assert.equal(
      toolRow.status,
      "cancelled",
      "aborted tool must be cancelled, not success/failed",
    );
  } finally {
    subscription.dispose();
    runtime.dispose();
    database.close();
  }
});

async function waitForFrames(
  frames: ConversationFrame[],
  predicate: () => boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        "waitForFrames timed out; frames=" +
          String(frames.length) +
          " toolStatus=" +
          String(latestToolStatus(frames)),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function latestPending(frames: ConversationFrame[]) {
  let pending: Array<{ interactionId: string }> = [];
  for (const frame of frames) {
    if (frame.payload.kind !== "deltas") continue;
    for (const delta of frame.payload.deltas) {
      if (delta.op === "state.updated" && delta.patch.pendingInteractions) {
        pending = delta.patch.pendingInteractions.map((item) => ({
          interactionId: item.interactionId,
        }));
      }
    }
  }
  return pending;
}

function latestToolStatus(frames: ConversationFrame[]): string | null {
  let status: string | null = null;
  for (const frame of frames) {
    if (frame.payload.kind !== "deltas") continue;
    for (const delta of frame.payload.deltas) {
      if (delta.op === "row.appended" && delta.row.kind === "toolCall") {
        status = delta.row.status;
      }
      if (delta.op === "row.upserted" && delta.row.kind === "toolCall") {
        status = delta.row.status;
      }
    }
  }
  return status;
}
