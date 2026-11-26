import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import type {
  ConversationFrame,
  ConversationRowOf,
  ConversationSnapshot,
  PendingInteraction,
} from "@vela/shared";
import {
  ProjectRepository,
  SessionRepository,
  SessionRuntime,
} from "@vela/services/node";
import type { ModelProvider, StreamChatParams, StreamEvent } from "@vela/agent-core";

/**
 * SessionRuntime 端到端测试。
 *
 * 覆盖的是这一轮重构的核心协议语义：
 * - `turnHeader` / `assistantText.state` / `toolCall.output` 的行模型；
 * - 权限是 `pendingInteractions` 状态（不是一次性 RPC 请求）；
 * - 停止 = `completedInterrupted` + 行终态 `interrupted`；
 * - 自动标题只覆盖 `titleSource="default"`。
 *
 * 用脚本化 Provider 代替真实模型：不依赖网络与密钥，且能确定性地产出
 * 工具调用、流式中断这些平时难以复现的事件序列。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-runtime-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  runtime: SessionRuntime;
  sessions: SessionRepository;
  sessionId: string;
  projectRoot: string;
  frames: ConversationFrame[];
  dispose(): void;
}

async function createHarness(provider: ModelProvider): Promise<Harness> {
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

  const runtime = new SessionRuntime({
    sessions,
    projects,
    createProvider: () => provider,
    resolveProviderConfig: () => ({ baseUrl: null, apiKey: null, kind: "mock" }),
  });

  const frames: ConversationFrame[] = [];
  const subscription = runtime.onDidEmitFrame(session.id)((frame) => frames.push(frame));

  return {
    runtime,
    sessions,
    sessionId: session.id,
    projectRoot,
    frames,
    dispose: () => {
      subscription.dispose();
      runtime.dispose();
      database.close();
    },
  };
}

function scriptedProvider(rounds: StreamEvent[][]): ModelProvider & {
  calls: StreamChatParams[];
} {
  const calls: StreamChatParams[] = [];
  let index = 0;
  return {
    id: "mock",
    modelId: "mock-1",
    calls,
    async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
      calls.push({ ...params, messages: structuredClone(params.messages) });
      const round = rounds[index];
      index += 1;
      if (!round) throw new Error("mock provider exhausted");
      for (const event of round) yield event;
    },
  };
}

/** 订阅一次拿最新快照（订阅回调会同步投递 snapshot）。 */
function latestSnapshot(runtime: SessionRuntime, sessionId: string): ConversationSnapshot {
  let snapshot: ConversationSnapshot | null = null;
  const subscription = runtime.onDidEmitFrame(sessionId)((frame) => {
    if (frame.payload.kind === "snapshot") snapshot = frame.payload;
  });
  subscription.dispose();
  assert.ok(snapshot, "snapshot must be delivered on subscribe");
  return snapshot;
}

function pendingFromFrames(frames: ConversationFrame[]): PendingInteraction[] {
  let latest: PendingInteraction[] = [];
  for (const frame of frames) {
    if (frame.payload.kind !== "deltas") continue;
    for (const delta of frame.payload.deltas) {
      if (delta.op === "state.updated" && delta.patch.pendingInteractions) {
        latest = delta.patch.pendingInteractions;
      }
    }
  }
  return latest;
}

test("text turn: turnHeader, assistantText.state, control and meta", async () => {
  const provider = scriptedProvider([
    [
      { type: "reasoning.delta", text: "thinking..." },
      { type: "text.delta", text: "Hello " },
      { type: "text.delta", text: "world" },
      { type: "usage", inputTokens: 10, outputTokens: 5 },
      { type: "finish", reason: "stop" },
    ],
  ]);
  const harness = await createHarness(provider);
  try {
    await harness.runtime.send(harness.sessionId, "hi there");

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.equal(snapshot.control.phase, "completedSuccess");
    assert.equal(snapshot.control.canStop, false);
    assert.equal(snapshot.meta.title, "hi there");
    assert.equal(snapshot.meta.titleSource, "generated");

    const kinds = snapshot.rows.window.map((row) => row.kind);
    assert.deepEqual(kinds, ["turnHeader", "userInput", "reasoning", "assistantText"]);

    const header = snapshot.rows.window[0] as ConversationRowOf<"turnHeader">;
    assert.equal(header.origin, "userInput");
    assert.equal(header.state, "completedSuccess");
    assert.ok(header.endedAt !== undefined, "turn header must carry endedAt");
    assert.equal(header.outputTokens, 5);

    const reasoning = snapshot.rows.window[2] as ConversationRowOf<"reasoning">;
    assert.equal(reasoning.text, "thinking...");
    assert.equal(reasoning.state, "complete");

    const text = snapshot.rows.window[3] as ConversationRowOf<"assistantText">;
    assert.equal(text.text, "Hello world");
    assert.equal(text.state, "complete");

    // 用量按轮累计。
    assert.equal(snapshot.usage.cumulative.inputTokens, 10);
    assert.equal(snapshot.usage.cumulative.outputTokens, 5);
    assert.equal(snapshot.rows.totalCount, 4);
    assert.equal(snapshot.rows.firstRowId, header.rowId);
  } finally {
    harness.dispose();
  }
});

test("permission is pendingInteractions state; allow executes the tool", async () => {
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_1", toolName: "Write" },
      { type: "toolCall.delta", toolCallId: "call_1", inputTextDelta: '{"file_path":"a.txt",' },
      { type: "toolCall.delta", toolCallId: "call_1", inputTextDelta: '"content":"hello"}' },
      {
        type: "toolCall.input",
        toolCallId: "call_1",
        input: { file_path: "a.txt", content: "hello" },
      },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "done" },
      { type: "finish", reason: "stop" },
    ],
  ]);
  const harness = await createHarness(provider);
  try {
    const sendPromise = harness.runtime.send(harness.sessionId, "write a file");

    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending, "permission interaction must be pushed");
    assert.equal(pending.kind, "permission");
    assert.equal(pending.payload.toolName, "Write");
    assert.equal(pending.payload.summary.length > 0, true);
    assert.ok(pending.anchorRowId !== null, "interaction must anchor to the tool row");

    harness.runtime.respondPermission(harness.sessionId, pending.interactionId, "allow");
    await sendPromise;

    assert.ok(existsSync(join(harness.projectRoot, "a.txt")), "tool must actually run");
    assert.deepEqual(pendingFromFrames(harness.frames), [], "interaction clears after response");

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    const toolRow = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"toolCall"> => row.kind === "toolCall",
    );
    assert.ok(toolRow, "tool row must be persisted");
    assert.equal(toolRow.status, "success");
    assert.ok(toolRow.output !== undefined, "tool output is a structured object");
    assert.match(toolRow.output.text, /a\.txt/);
    assert.equal(toolRow.error, undefined);

    // 第二轮的工具结果必须回灌：Provider 的第 2 次调用里应有 role=tool 的消息。
    const secondCall = provider.calls[1];
    assert.ok(secondCall, "provider must be called again after tool result");
    const toolMessage = secondCall.messages.find((message) => message.role === "tool");
    assert.ok(toolMessage, "tool result must be fed back to the model");
    assert.equal(toolMessage.toolCallId, "call_1");
  } finally {
    harness.dispose();
  }
});

test("deny: tool row is cancelled without an error, turn still completes", async () => {
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_deny", toolName: "Bash" },
      {
        type: "toolCall.input",
        toolCallId: "call_deny",
        input: { command: "echo hi" },
      },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider);
  try {
    const sendPromise = harness.runtime.send(harness.sessionId, "run something");
    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending);
    harness.runtime.respondPermission(harness.sessionId, pending.interactionId, "deny");
    await sendPromise;

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    const toolRow = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"toolCall"> => row.kind === "toolCall",
    );
    assert.ok(toolRow);
    assert.equal(toolRow.status, "cancelled");
    assert.equal(toolRow.error, undefined);
    assert.equal(snapshot.control.phase, "completedSuccess");
  } finally {
    harness.dispose();
  }
});

test("stop: phase and text row settle as interrupted, pending interaction is cleared", async () => {
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
      yield { type: "text.delta", text: "partial answer" };
      // 卡住直到被停止：模拟一个仍在生成的响应。
      await new Promise<never>((_, reject) => {
        params.signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    },
  };
  const harness = await createHarness(provider);
  try {
    const sendPromise = harness.runtime.send(harness.sessionId, "start");
    // 等待首个正文行真正落库：`send` 开始时的 state.updated 帧不能作为
    // "模型已产出内容"的依据，否则会在流式行建立前就取消。
    await waitFor(() =>
      harness.frames.some(
        (frame) =>
          frame.payload.kind === "deltas" &&
          frame.payload.deltas.some(
            (delta) => delta.op === "row.appended" && delta.row.kind === "assistantText",
          ),
      ),
    );

    harness.runtime.cancel(harness.sessionId);
    await sendPromise;

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.equal(snapshot.control.phase, "completedInterrupted");
    assert.equal(snapshot.control.canStop, false);
    assert.deepEqual(snapshot.pendingInteractions, []);

    const text = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"assistantText"> => row.kind === "assistantText",
    );
    assert.ok(text);
    assert.equal(text.state, "interrupted");

    const header = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"turnHeader"> => row.kind === "turnHeader",
    );
    assert.ok(header);
    assert.equal(header.state, "completedInterrupted");
  } finally {
    harness.dispose();
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
