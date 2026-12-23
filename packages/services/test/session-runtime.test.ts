import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import type {
  ConversationFrame,
  ConversationRowOf,
  ConversationSnapshot,
  PendingInteraction,
  SessionChange,
} from "@vela/shared";
import {
  AgentService,
  ProjectRepository,
  SessionRepository,
  SessionRuntime,
} from "@vela/services/node";
import type { SessionRuntimeDeps } from "@vela/services/node";
import type {
  ModelProvider,
  StreamChatParams,
  StreamEvent,
} from "@vela/agent-core";
import { MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE } from "@vela/agent-core";
import { createSkillsService } from "../src/skills/service.js";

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

async function createHarness(
  provider: ModelProvider,
  options: {
    subscribeFrames?: boolean;
    createProvider?: SessionRuntimeDeps["createProvider"];
    resolveModelLimits?: SessionRuntimeDeps["resolveModelLimits"];
    microcompactPolicy?: SessionRuntimeDeps["microcompactPolicy"];
    attachmentReader?: SessionRuntimeDeps["attachmentReader"];
    skills?: SessionRuntimeDeps["skills"];
  } = {},
): Promise<Harness> {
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
    createProvider: options.createProvider ?? (() => provider),
    resolveModelLimits: options.resolveModelLimits,
    attachmentReader: options.attachmentReader,
    skills: options.skills,
    resolveProviderConfig: () => ({
      baseUrl: null,
      apiKey: null,
      kind: "mock",
    }),
    ...(options.microcompactPolicy
      ? { microcompactPolicy: options.microcompactPolicy }
      : {}),
  });

  const frames: ConversationFrame[] = [];
  // 订阅会阻止 runtime 在最后一个监听器离开时回收 emitter；验证重新订阅的
  // 回归用例必须关掉它，否则测不到“缓存了已删除 emitter”的路径。
  const subscription =
    options.subscribeFrames === false
      ? null
      : runtime.onDidEmitFrame(session.id)((frame) => frames.push(frame));

  return {
    runtime,
    sessions,
    sessionId: session.id,
    projectRoot,
    frames,
    dispose: () => {
      subscription?.dispose();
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

test("explicit skill references reach the model and history only from enabled skills in user turns", async () => {
  const homeDirectory = mkdtempSync(join(dir, "skills-home-"));
  const { service, skillPort } = createSkillsService({
    homeDirectory,
    stateFilePath: join(homeDirectory, "skills-state.json"),
  });
  const provider = scriptedProvider(Array.from({ length: 4 }, () => [{ type: "finish", reason: "stop" }]));
  const harness = await createHarness(provider, {
    skills: { port: skillPort, buildPromptContext: service.buildPromptContext },
  });
  try {
    const folder = join(harness.projectRoot, ".agents", "skills", "review");
    mkdirSync(folder, { recursive: true });
    const body = "SKILL_BODY_FOR_USER_REFERENCE";
    writeFileSync(join(folder, "SKILL.md"), "---\nname: review\ndescription: review instructions\n---\n" + body);
    const prompt = "Please run $review";
    await harness.runtime.startTurn(harness.sessionId, prompt);
    assert.match(String(provider.calls[0]?.messages.at(-1)?.content), /SKILL_BODY_FOR_USER_REFERENCE/);
    assert.equal(harness.sessions.readRows(harness.sessionId).find((row) => row.kind === "userInput")?.text, prompt);

    const parent = harness.sessions.findById(harness.sessionId)!;
    const child = harness.sessions.create({
      projectId: parent.projectId, model: parent.model, sessionKind: "subagent_child", parentSessionId: parent.id,
    });
    await harness.runtime.startTurn(child.id, prompt);
    assert.equal(provider.calls[1]?.messages.at(-1)?.content, prompt);
    await harness.runtime.startTurn(parent.id, prompt, undefined, { origin: "backgroundResult" });
    assert.equal(provider.calls[2]?.messages.at(-1)?.content, prompt);

    const listed = await service.list({ workspacePath: harness.projectRoot });
    const skill = listed.skills.find((item) => item.name === "review")!;
    await service.setEnabled({ workspacePath: harness.projectRoot, skillId: skill.id, enabled: false });
    await harness.runtime.startTurn(parent.id, prompt);
    const messages = provider.calls[3]!.messages;
    assert.equal(messages.at(-1)?.content, prompt);
    assert.ok(messages.slice(0, -1).some((message) => String(message.content).includes(body)));
  } finally {
    harness.dispose();
  }
});

/** 订阅一次拿最新快照（订阅回调会同步投递 snapshot）。 */
function latestSnapshot(
  runtime: SessionRuntime,
  sessionId: string,
): ConversationSnapshot {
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
    await harness.runtime.startTurn(harness.sessionId, "hi there");

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.equal(snapshot.control.phase, "completedSuccess");
    assert.equal(snapshot.control.canStop, false);
    assert.equal(snapshot.meta.title, "hi there");
    assert.equal(snapshot.meta.titleSource, "generated");

    const kinds = snapshot.rows.window.map((row) => row.kind);
    assert.deepEqual(kinds, [
      "turnHeader",
      "userInput",
      "reasoning",
      "assistantText",
    ]);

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
      {
        type: "toolCall.delta",
        toolCallId: "call_1",
        inputTextDelta: '{"file_path":"a.txt",',
      },
      {
        type: "toolCall.delta",
        toolCallId: "call_1",
        inputTextDelta: '"content":"hello"}',
      },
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
    const sendPromise = harness.runtime.startTurn(
      harness.sessionId,
      "write a file",
    );

    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending, "permission interaction must be pushed");
    assert.equal(pending.kind, "permission");
    assert.equal(pending.payload.toolName, "Write");
    assert.equal(pending.payload.summary.length > 0, true);
    assert.ok(
      pending.anchorRowId !== null,
      "interaction must anchor to the tool row",
    );

    harness.runtime.respondPermission(
      harness.sessionId,
      pending.interactionId,
      "allow",
    );
    await sendPromise;

    assert.ok(
      existsSync(join(harness.projectRoot, "a.txt")),
      "tool must actually run",
    );
    assert.deepEqual(
      pendingFromFrames(harness.frames),
      [],
      "interaction clears after response",
    );

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    const toolRow = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"toolCall"> => row.kind === "toolCall",
    );
    assert.ok(toolRow, "tool row must be persisted");
    assert.equal(toolRow.status, "success");
    assert.ok(
      toolRow.output !== undefined,
      "tool output is a structured object",
    );
    assert.match(toolRow.output.text, /a\.txt/);
    assert.equal(toolRow.error, undefined);

    // 第二轮的工具结果必须回灌：Provider 的第 2 次调用里应有 role=tool 的消息。
    const secondCall = provider.calls[1];
    assert.ok(secondCall, "provider must be called again after tool result");
    const toolMessage = secondCall.messages.find(
      (message) => message.role === "tool",
    );
    assert.ok(toolMessage, "tool result must be fed back to the model");
    assert.equal(toolMessage.toolCallId, "call_1");
  } finally {
    harness.dispose();
  }
});

test("session permission rules survive turn boundary (ZCode sessionRules lifetime)", async () => {
  // 回归：轮尾曾无条件 forgetSession，导致「本会话始终允许」下一轮失效。
  // ZCode persistPermissionUpdates 只累积到 PermissionService.sessionRules，
  // 生命周期与会话一致，清理由会话删除负责。
  const writeCall = (callId: string) => [
    { type: "toolCall.start", toolCallId: callId, toolName: "Write" },
    {
      type: "toolCall.delta",
      toolCallId: callId,
      inputTextDelta: '{"file_path":"allowed.txt",',
    },
    {
      type: "toolCall.delta",
      toolCallId: callId,
      inputTextDelta: '"content":"hello"}',
    },
    {
      type: "toolCall.input",
      toolCallId: callId,
      input: { file_path: "allowed.txt", content: "hello" },
    },
    { type: "finish", reason: "toolUse" },
  ];
  const provider = scriptedProvider([
    writeCall("call_1"),
    [{ type: "text.delta", text: "done" }, { type: "finish", reason: "stop" }],
    writeCall("call_2"),
    [{ type: "text.delta", text: "done" }, { type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider);
  try {
    const firstTurn = harness.runtime.startTurn(
      harness.sessionId,
      "write once",
    );
    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending);
    harness.runtime.respondPermission(
      harness.sessionId,
      pending.interactionId,
      "allow",
      pending.payload.options.find((option) => option.optionId === "allowSession")!.permissionUpdates,
    );
    await firstTurn;

    const secondTurn = harness.runtime.startTurn(
      harness.sessionId,
      "write again",
    );
    await secondTurn;
    assert.deepEqual(
      pendingFromFrames(harness.frames),
      [],
      "session rule must still short-circuit approval in the next turn",
    );
    assert.equal(provider.calls.length, 4);
  } finally {
    harness.dispose();
  }
});

test("external file reads follow permission mode: yolo/guarded auto-allow, build asks", async () => {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  const outside = join(folder, "external.md");
  writeFileSync(outside, "mode-marker");
  const read = (id: string): StreamEvent[] => [
    { type: "toolCall.start", toolName: "Read", toolCallId: id },
    { type: "toolCall.input", toolCallId: id, input: { file_path: outside } },
    { type: "finish", reason: "toolUse" },
  ];
  const done: StreamEvent[] = [{ type: "text.delta", text: "done" }, { type: "finish", reason: "stop" }];
  const provider = scriptedProvider([
    read("read_yolo"), done,
    read("read_guarded"), done,
    read("read_build"), done,
  ]);
  const harness = await createHarness(provider);
  const { runtime, sessionId, sessions, frames } = harness;
  const service = new AgentService(runtime);
  try {
    for (const mode of ["yolo", "guarded"] as const) {
      sessions.patch(sessionId, { permissionMode: mode });
      await runtime.startTurn(sessionId, `read in ${mode}`);
      assert.deepEqual(pendingFromFrames(frames), [], `${mode} must not ask for external reads`);
      assert.match(
        JSON.stringify(provider.calls.at(-1)!.messages),
        /mode-marker/,
        `${mode} must execute the external read`,
      );
      assert.deepEqual(await service.listExternalReadGrants({ sessionId }), []);
    }

    // build：项目外只读仍走一次性 ExternalReadScope 审批，拒绝即不读取。
    sessions.patch(sessionId, { permissionMode: "build" });
    const buildTurn = runtime.startTurn(sessionId, "read in build");
    await waitFor(() => pendingFromFrames(frames).length === 1);
    const pending = pendingFromFrames(frames)[0]!;
    assert.equal(pending.payload.externalRead?.kind, "file");
    await service.respondPermission({ sessionId, interactionId: pending.interactionId, decision: "deny" });
    await buildTurn;
    const denied = provider.calls.at(-1)!.messages.find(
      (entry) => entry.role === "tool" && entry.toolCallId === "read_build",
    );
    assert.match(JSON.stringify(denied), /permission_denied/);
    assert.deepEqual(await service.listExternalReadGrants({ sessionId }), []);
  } finally {
    harness.dispose();
  }
});

test("external file reads in build mode require their own revocable session grant", async () => {
  const folder = join(dir, randomUUID());
  mkdirSync(folder);
  const outside = join(folder, "external.md");
  const sibling = join(folder, "sibling.md");
  writeFileSync(outside, "permission-granted-marker");
  writeFileSync(sibling, "sibling-marker");
  const read = (id: string, path = outside): StreamEvent[] => [
    { type: "toolCall.start", toolName: "Read", toolCallId: id },
    { type: "toolCall.input", toolCallId: id, input: { file_path: path } },
    { type: "finish", reason: "toolUse" },
  ];
  const done: StreamEvent[] = [{ type: "text.delta", text: "done" }, { type: "finish", reason: "stop" }];
  const provider = scriptedProvider([
    read("read1"), done, read("read2"), done, read("read3", sibling), done,
    read("read4"), done, read("read5", sibling), done, read("read6"), done,
    read("read7", sibling),
  ]);
  const harness = await createHarness(provider);
  const { runtime, sessionId, sessions, frames } = harness;
  const service = new AgentService(runtime);
  try {
    sessions.patch(sessionId, { permissionMode: "build" });
    const first = runtime.startTurn(sessionId, "read");
    await waitFor(() => pendingFromFrames(frames).length === 1);
    const request = pendingFromFrames(frames)[0]!;
    assert.equal(request.payload.externalRead?.kind, "file");
    await service.respondPermission({ sessionId, interactionId: request.interactionId, decision: "allow", optionId: "allowReadFile" });
    await first;
    assert.match(JSON.stringify(provider.calls[1]!.messages), /permission-granted-marker/);
    const [fileScope] = await service.listExternalReadGrants({ sessionId });
    assert.equal(fileScope?.kind, "file");
    assert.deepEqual(await service.listExternalReadGrants({ sessionId: "other" }), []);
    await runtime.startTurn(sessionId, "read again");
    const third = runtime.startTurn(sessionId, "read sibling");
    await waitFor(() => pendingFromFrames(frames).length === 1);
    const next = pendingFromFrames(frames)[0]!;
    assert.equal(next.payload.externalRead?.path.endsWith("sibling.md"), true);
    await service.respondPermission({ sessionId, interactionId: next.interactionId, decision: "allow", optionId: "allowReadDirectory" });
    await third;
    const directoryScope = (await service.listExternalReadGrants({ sessionId })).find((scope) => scope.kind === "directory")!;
    await service.revokeExternalReadGrant({ sessionId, scope: fileScope! });
    assert.deepEqual(await service.listExternalReadGrants({ sessionId }), [directoryScope]);
    await runtime.startTurn(sessionId, "read with the directory grant");
    await service.revokeExternalReadGrant({ sessionId, scope: directoryScope });
    const fifth = runtime.startTurn(sessionId, "read after revoking the directory");
    await waitFor(() => pendingFromFrames(frames).length === 1);
    await service.respondPermission({ sessionId, interactionId: pendingFromFrames(frames)[0]!.interactionId, decision: "deny" });
    await fifth;
    const denied = provider.calls[9]!.messages.find((entry) => entry.role === "tool" && entry.toolCallId === "read5");
    assert.match(JSON.stringify(denied), /permission_denied/);
    const sixth = runtime.startTurn(sessionId, "allow once");
    await waitFor(() => pendingFromFrames(frames).length === 1);
    await service.respondPermission({ sessionId, interactionId: pendingFromFrames(frames)[0]!.interactionId, decision: "allow", optionId: "allow" });
    await sixth;
    assert.deepEqual(await service.listExternalReadGrants({ sessionId }), []);
    const seventh = runtime.startTurn(sessionId, "cancel request");
    await waitFor(() => pendingFromFrames(frames).length === 1);
    const stale = pendingFromFrames(frames)[0]!.interactionId;
    runtime.cancel(sessionId);
    await seventh;
    assert.deepEqual(pendingFromFrames(frames), []);
    await assert.rejects(async () => service.respondPermission({ sessionId, interactionId: stale, decision: "allow", optionId: "allowReadDirectory" }), /permission.not-found/);
    assert.deepEqual(await service.listExternalReadGrants({ sessionId }), []);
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
    const sendPromise = harness.runtime.startTurn(
      harness.sessionId,
      "run something",
    );
    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending);
    harness.runtime.respondPermission(
      harness.sessionId,
      pending.interactionId,
      "deny",
    );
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
    const sendPromise = harness.runtime.startTurn(harness.sessionId, "start");
    // 等待首个正文行真正落库：`send` 开始时的 state.updated 帧不能作为
    // "模型已产出内容"的依据，否则会在流式行建立前就取消。
    await waitFor(() =>
      harness.frames.some(
        (frame) =>
          frame.payload.kind === "deltas" &&
          frame.payload.deltas.some(
            (delta) =>
              delta.op === "row.appended" && delta.row.kind === "assistantText",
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
      (row): row is ConversationRowOf<"assistantText"> =>
        row.kind === "assistantText",
    );
    assert.ok(text);
    assert.equal(text.state, "interrupted");

    const header = snapshot.rows.window.find(
      (row): row is ConversationRowOf<"turnHeader"> =>
        row.kind === "turnHeader",
    );
    assert.ok(header);
    assert.equal(header.state, "completedInterrupted");
  } finally {
    harness.dispose();
  }
});

test("AgentService: re-subscribe after last listener leaves still receives deltas", async () => {
  const provider = scriptedProvider([
    [
      { type: "text.delta", text: "ok" },
      { type: "finish", reason: "stop" },
    ],
  ]);
  const harness = await createHarness(provider, { subscribeFrames: false });
  try {
    const agent = new AgentService(harness.runtime);

    // 先订阅再退订：runtime 在最后一个监听器离开时会回收 emitter。
    // 曾被 AgentService 按 sessionId 缓存的旧 Event 会继续指向这个死 emitter，
    // 重新订阅只能拿到 snapshot，后续广播全部丢失。
    agent
      .onDynamicSessionEvent({ sessionId: harness.sessionId })(() => {})
      .dispose();

    const frames: ConversationFrame[] = [];
    const second = agent.onDynamicSessionEvent({
      sessionId: harness.sessionId,
    })((frame) => frames.push(frame));

    await harness.runtime.startTurn(harness.sessionId, "after re-subscribe");

    await waitFor(() =>
      frames.some(
        (frame) =>
          frame.payload.kind === "deltas" &&
          frame.payload.deltas.some(
            (delta) =>
              delta.op === "row.appended" && delta.row.kind === "assistantText",
          ),
      ),
    );
    second.dispose();
  } finally {
    harness.dispose();
  }
});

test("AgentService: subscribing a missing session fails fast", async () => {
  const harness = await createHarness(scriptedProvider([]));
  try {
    const agent = new AgentService(harness.runtime);

    // 已删除的会话若在 listen 阶段静默成功，客户端只能等首帧超时才看到失败；
    // 服务端同步抛错才能转成 rpc.listen 的错误回包。
    assert.throws(
      () => agent.onDynamicSessionEvent({ sessionId: "ses_missing" }),
      /session\.not-found/,
    );
  } finally {
    harness.dispose();
  }
});

test("send: a setup failure after the header lands settles as failed", async () => {
  const harness = await createHarness(scriptedProvider([]), {
    createProvider: () => {
      throw new Error("provider factory exploded");
    },
  });
  try {
    // 以前 createProvider 在 try 之外抛错：turnHeader 永远停在 running，
    // activeTurns 又没登记，界面既不能停止也收不到失败帧。
    await harness.runtime.startTurn(harness.sessionId, "will fail at setup");

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    const header = snapshot.rows.window[0] as ConversationRowOf<"turnHeader">;
    assert.equal(header.state, "failed");
    assert.ok(snapshot.rows.window.some((row) => row.kind === "userInput" && row.text === "will fail at setup"));
    assert.equal(snapshot.control.phase, "error");
    assert.equal(snapshot.control.canStop, false);
    assert.equal(snapshot.control.lastError?.code, "fault.providerRequest");
  } finally {
    harness.dispose();
  }
});

test("queue: running submit enqueues, then auto-drains after the turn completes", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: StreamChatParams[] = [];
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
      calls.push({ ...params, messages: structuredClone(params.messages) });
      if (calls.length === 1) {
        yield { type: "text.delta", text: "first" };
        await gate;
        yield { type: "finish", reason: "stop" };
        return;
      }
      yield { type: "text.delta", text: "second" };
      yield { type: "finish", reason: "stop" };
    },
  };
  const harness = await createHarness(provider);
  try {
    const first = harness.runtime.startTurn(harness.sessionId, "one");
    await waitFor(() => harness.runtime.isRunning(harness.sessionId));

    // 运行中提交：入队而不是 session.busy；队列进状态面。
    assert.equal(harness.runtime.submit(harness.sessionId, "two"), "enqueue");
    const queued = latestSnapshot(harness.runtime, harness.sessionId).queue;
    assert.equal(queued.items.length, 1);
    assert.equal(queued.items[0]?.text, "two");
    assert.equal(queued.autoDrain, true);

    release();
    await first;
    // 队列项在 turn 正常结束后自动续跑（ZCode assistantComplete 即消费）。
    await waitFor(() => calls.length === 2);
    await waitFor(() => !harness.runtime.isRunning(harness.sessionId));

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.equal(snapshot.queue.items.length, 0);
    const userTexts = snapshot.rows.window.flatMap((row) =>
      row.kind === "userInput" ? [row.text] : [],
    );
    assert.deepEqual(userTexts, ["one", "two"]);
  } finally {
    release();
    harness.dispose();
  }
});

test("queue: cold restart restores pending handoff and attachments, then resumes exactly once", async () => {
  const root = mkdtempSync(join(dir, "queue-recovery-"));
  const coldPath = join(root, "cold.sqlite");
  const attachment = { id: "att_queue", name: "note.txt", mediaType: "text/plain", sizeBytes: 4, kind: "text" } as const;
  const boot = async (path: string) => {
    const database = await openDatabase(path);
    const sessions = new SessionRepository(database.db, database.sqlite);
    const projects = new ProjectRepository(database.db, database.sqlite);
    sessions.resetInterruptedStatuses();
    const provider = scriptedProvider(Array.from({ length: 4 }, () => [{ type: "finish", reason: "stop" }]));
    const runtime = new SessionRuntime({
      sessions, projects, createProvider: () => provider,
      resolveProviderConfig: () => ({ baseUrl: null, apiKey: null, kind: "mock" }),
      attachmentReader: { async readTextContent() { return "note"; }, async readImageBase64() { return null; } },
    });
    return { database, sessions, projects, runtime, provider,
      async close() { await runtime.dispose(); database.close(); },
    };
  };
  const warm = await boot(join(root, "warm.sqlite"));
  const sessionId = warm.sessions.create({
    projectId: warm.projects.add({ rootPath: root }).id,
    model: { providerId: "mock", modelId: "mock-1" },
  }).id;
  const { queue } = warm.runtime;
  const accepted = queue.enqueue(sessionId, "accepted");
  const pending = queue.enqueue(sessionId, "pending");
  const inFlight = queue.enqueue(sessionId, "handoff", [attachment]);
  const last = queue.enqueue(sessionId, "edit me");
  try {
    queue.edit(sessionId, last.queueItemId, "edited");
    queue.reorder(sessionId, last.queueItemId, pending.queueItemId);
    queue.setAutoDrain(sessionId, false);
    queue.sendNow(sessionId, accepted.queueItemId);
    await waitFor(() => !warm.runtime.isRunning(sessionId));
    // 用户行现在同步写入。在 header 已经提交、用户行尚未消费交接项时保存进程映像。
    let captured: string[] | undefined;
    const capture = warm.runtime.onDidEmitFrame(sessionId)((frame) => {
      if (frame.payload.kind !== "deltas" || !frame.payload.deltas.some((delta) =>
        delta.op === "row.appended" && delta.row.kind === "turnHeader")) return;
      captured = warm.sessions.readRows(sessionId).flatMap((row) => row.kind === "userInput" ? [row.text] : []);
      warm.database.sqlite.prepare("VACUUM INTO ?").run(coldPath);
    });
    queue.sendNow(sessionId, inFlight.queueItemId);
    capture.dispose();
    assert.deepEqual(captured, ["accepted"]);
    assert.equal(warm.runtime.isRunning(sessionId), true);
  } finally {
    await warm.close();
  }
  const cold = await boot(coldPath);
  try {
    const snapshot = latestSnapshot(cold.runtime, sessionId);
    assert.deepEqual(snapshot.queue, {
      items: [inFlight, { ...last, text: "edited" }, pending], autoDrain: false, pauseReason: "restarted",
    });
    assert.equal(cold.provider.calls.length, 0);
    cold.runtime.queue.setAutoDrain(sessionId, true);
    await waitFor(() => !cold.runtime.isRunning(sessionId));
    const finished = latestSnapshot(cold.runtime, sessionId);
    assert.deepEqual(finished.rows.window.flatMap(row => row.kind === "userInput" ? [row.text] : []),
      ["accepted", "handoff", "edited", "pending"]);
    assert.deepEqual(finished.queue.items, []);
    assert.equal(cold.provider.calls.length, 3);
    assert.match(String(cold.provider.calls[0]?.messages.at(-1)?.content), /note\.txt[^]*note[^]*handoff/);
  } finally {
    await cold.close();
  }
});

test("queue: user stop pauses auto-drain and keeps the item", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(): AsyncIterable<StreamEvent> {
      yield { type: "text.delta", text: "working" };
      await gate;
      yield { type: "finish", reason: "stop" };
    },
  };
  const harness = await createHarness(provider);
  try {
    const first = harness.runtime.startTurn(harness.sessionId, "one");
    await waitFor(() => harness.runtime.isRunning(harness.sessionId));
    const selected = harness.runtime.queue.enqueue(harness.sessionId, "two");
    harness.runtime.queue.sendNow(harness.sessionId, selected.queueItemId);

    harness.runtime.cancel(harness.sessionId);
    release();
    await first;

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.equal(snapshot.control.phase, "completedInterrupted");
    assert.equal(
      snapshot.queue.items.length,
      1,
      "interrupted turn must not consume the queue",
    );
    assert.equal(snapshot.queue.autoDrain, false);
    assert.equal(snapshot.queue.pauseReason, "stopped");
    assert.deepEqual(snapshot.queue.items[0], selected);

    // 「继续」之后 idle 立即消费队首（ZCode setAutoDrain(true) 语义）。
    harness.runtime.queue.setAutoDrain(harness.sessionId, true);
    await waitFor(() => harness.runtime.isRunning(harness.sessionId));
    release();
    await waitFor(() => !harness.runtime.isRunning(harness.sessionId));
  } finally {
    release();
    harness.dispose();
  }
});

test("queue: edit + reorder rewrite pending items (ZCode editQueueItem / reorderQueueItem)", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: StreamChatParams[] = [];
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
      calls.push({ ...params, messages: structuredClone(params.messages) });
      if (calls.length === 1) {
        yield { type: "text.delta", text: "first" };
        await gate;
      }
      yield { type: "finish", reason: "stop" };
    },
  };
  const harness = await createHarness(provider);
  try {
    const first = harness.runtime.startTurn(harness.sessionId, "one");
    await waitFor(() => harness.runtime.isRunning(harness.sessionId));
    harness.runtime.submit(harness.sessionId, "two");
    harness.runtime.submit(harness.sessionId, "three");

    const before = latestSnapshot(harness.runtime, harness.sessionId).queue
      .items;
    const second = before[0];
    const third = before[1];
    assert.ok(second && third);

    // 原地编辑 + 上移（reorderQueueItem：插到目标之前）。
    harness.runtime.queue.edit(
      harness.sessionId,
      third.queueItemId,
      "three-edited",
    );
    harness.runtime.queue.reorder(
      harness.sessionId,
      third.queueItemId,
      second.queueItemId,
    );
    const after = latestSnapshot(harness.runtime, harness.sessionId).queue;
    assert.deepEqual(
      after.items.map((item) => item.text),
      ["three-edited", "two"],
    );

    release();
    await first;
    await waitFor(() => !harness.runtime.isRunning(harness.sessionId));
    // 消费顺序跟随新队列：编辑后的文本按重排后的位置入轮。
    const userTexts = latestSnapshot(
      harness.runtime,
      harness.sessionId,
    ).rows.window.flatMap((row) =>
      row.kind === "userInput" ? [row.text] : [],
    );
    assert.deepEqual(userTexts, ["one", "three-edited", "two"]);
  } finally {
    release();
    harness.dispose();
  }
});

test("requestedDelivery=startNow and sendNow preserve every input during preemption", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: StreamChatParams[] = [];
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
      calls.push({ ...params });
      if (calls.length === 1) {
        yield { type: "text.delta", text: "first" };
        await gate;
        yield { type: "finish", reason: "stop" };
        return;
      }
      yield { type: "finish", reason: "stop" };
    },
  };
  const harness = await createHarness(provider);
  try {
    const first = harness.runtime.startTurn(harness.sessionId, "one");
    await waitFor(() => calls.length === 1);
    harness.runtime.submit(harness.sessionId, "two");
    const selected = harness.runtime.queue.enqueue(harness.sessionId, "selected");
    assert.throws(() => harness.runtime.queue.reorder(harness.sessionId, selected.queueItemId, "stale-target"));
    assert.equal(
      harness.runtime.submit(harness.sessionId, "preempt", "startNow"),
      "startNow",
    );
    harness.runtime.queue.sendNow(harness.sessionId, selected.queueItemId);
    harness.runtime.queue.sendNow(harness.sessionId, selected.queueItemId);
    harness.runtime.submit(harness.sessionId, "urgent", "startNow");
    assert.deepEqual(latestSnapshot(harness.runtime, harness.sessionId).queue.items.map((item) => item.text),
      ["preempt", "selected", "urgent", "two"]);
    release();
    await first;

    // 抢占文本立即开跑（promoted 通道），此后队列照常自动续跑。
    await waitFor(() => !harness.runtime.isRunning(harness.sessionId));
    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    const userTexts = snapshot.rows.window.flatMap((row) =>
      row.kind === "userInput" ? [row.text] : [],
    );
    assert.deepEqual(userTexts, ["one", "preempt", "selected", "urgent", "two"]);
    // 被抢占的轮是 interrupted；抢占不触发队列暂停（这是抢占不是停止）。
    const headerStates = snapshot.rows.window.flatMap((row) =>
      row.kind === "turnHeader" ? [row.state] : [],
    );
    assert.equal(headerStates[0], "completedInterrupted");
    assert.equal(snapshot.queue.items.length, 0);
    assert.equal(snapshot.queue.autoDrain, true);
  } finally {
    release();
    harness.dispose();
  }
});

test("session changes: create / phase / patch / remove are pushed", async () => {
  const harness = await createHarness(scriptedProvider([]));
  try {
    const projectId = harness.sessions.findById(harness.sessionId)?.projectId;
    assert.ok(projectId);

    const changes: SessionChange[] = [];
    const subscription = harness.sessions.onDidChange((change) =>
      changes.push(change),
    );

    const created = harness.sessions.create({ projectId });
    harness.sessions.setPhase(created.id, "running");
    harness.sessions.patch(created.id, { title: "renamed" });
    harness.sessions.remove(created.id);
    subscription.dispose();

    assert.deepEqual(
      changes.map((change) => change.kind),
      ["upserted", "upserted", "upserted", "removed"],
    );
    const lastUpsert = changes[2];
    assert.equal(
      lastUpsert?.kind === "upserted" ? lastUpsert.session.title : null,
      "renamed",
    );
    const removed = changes[3];
    assert.equal(
      removed?.kind === "removed" ? removed.sessionId : null,
      created.id,
    );
    assert.equal(
      removed?.kind === "removed" ? removed.projectId : null,
      projectId,
    );
  } finally {
    harness.dispose();
  }
});

test("rowsRange: cursor page is ascending and reports hasMore", async () => {
  const provider = scriptedProvider([
    [
      { type: "reasoning.delta", text: "thinking" },
      { type: "text.delta", text: "hello" },
      { type: "finish", reason: "stop" },
    ],
  ]);
  const harness = await createHarness(provider);
  try {
    await harness.runtime.startTurn(harness.sessionId, "hi");

    const tail = harness.sessions.readRowsRange(harness.sessionId, {
      limit: 2,
    });
    assert.deepEqual(
      tail.rows.map((row) => row.rowId),
      [...tail.rows.map((row) => row.rowId)].sort(
        (left, right) => left - right,
      ),
      "page must be ascending",
    );
    assert.equal(tail.rows.length, 2);
    assert.equal(tail.hasMore, true);

    const beforeRowId = tail.rows[0]?.rowId;
    assert.ok(beforeRowId !== undefined);
    const older = harness.sessions.readRowsRange(harness.sessionId, {
      beforeRowId,
      limit: 20,
    });
    assert.equal(older.hasMore, false);
    assert.ok(older.rows.every((row) => row.rowId < beforeRowId));
  } finally {
    harness.dispose();
  }
});

test("文件变更：Write 产生 checkpoint，撤销回写 before 并标记 header", async () => {
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_write", toolName: "Write" },
      {
        type: "toolCall.input",
        toolCallId: "call_write",
        input: {
          file_path: "notes/added.txt",
          content: "line one\nline two\n",
        },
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
    const sendPromise = harness.runtime.startTurn(
      harness.sessionId,
      "write notes",
    );
    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending);
    harness.runtime.respondPermission(
      harness.sessionId,
      pending.interactionId,
      "allow",
    );
    await sendPromise;

    const header = harness.sessions
      .readRows(harness.sessionId)
      .find(
        (row): row is ConversationRowOf<"turnHeader"> =>
          row.kind === "turnHeader",
      );
    assert.ok(header);
    assert.deepEqual(header.fileChanges, {
      files: 1,
      additions: 2,
      deletions: 0,
      state: "active",
    });

    const items = harness.runtime.fileChangesFor(
      harness.sessionId,
      header.turnId,
    );
    assert.deepEqual(items, [
      {
        relativePath: "notes/added.txt",
        additions: 2,
        deletions: 0,
        beforeContent: null,
        afterContent: "line one\nline two\n",
      },
    ]);

    const preview = await harness.runtime.previewFileRewind(
      harness.sessionId,
      header.turnId,
    );
    assert.equal(preview.canApply, true);

    const result = await harness.runtime.rewindFiles(
      harness.sessionId,
      header.turnId,
    );
    assert.equal(result.applied, true);
    assert.equal(
      existsSync(join(harness.projectRoot, "notes/added.txt")),
      false,
    );

    const reverted = harness.sessions
      .readRows(harness.sessionId)
      .find(
        (row): row is ConversationRowOf<"turnHeader"> =>
          row.kind === "turnHeader",
      );
    assert.equal(reverted?.fileChanges?.state, "reverted");
    assert.deepEqual(
      harness.runtime.fileChangesFor(harness.sessionId, header.turnId),
      [],
    );
  } finally {
    harness.dispose();
  }
});

test("文件变更：覆盖已有文件后可撤销回原内容", async () => {
  const harness = await createHarness(
    scriptedProvider([
      [
        { type: "toolCall.start", toolCallId: "call_read", toolName: "Read" },
        {
          type: "toolCall.input",
          toolCallId: "call_read",
          input: { file_path: "existing.txt" },
        },
        { type: "finish", reason: "toolUse" },
      ],
      [
        {
          type: "toolCall.start",
          toolCallId: "call_overwrite",
          toolName: "Write",
        },
        {
          type: "toolCall.input",
          toolCallId: "call_overwrite",
          input: { file_path: "existing.txt", content: "new content\n" },
        },
        { type: "finish", reason: "toolUse" },
      ],
      [{ type: "finish", reason: "stop" }],
    ]),
  );
  try {
    writeFileSync(
      join(harness.projectRoot, "existing.txt"),
      "old content\n",
      "utf8",
    );
    const sendPromise = harness.runtime.startTurn(
      harness.sessionId,
      "overwrite",
    );
    await waitFor(() => pendingFromFrames(harness.frames).length > 0);
    const pending = pendingFromFrames(harness.frames)[0];
    assert.ok(pending);
    assert.equal(pending.payload.toolName, "Write");
    harness.runtime.respondPermission(
      harness.sessionId,
      pending.interactionId,
      "allow",
    );
    await sendPromise;

    const header = harness.sessions
      .readRows(harness.sessionId)
      .find(
        (row): row is ConversationRowOf<"turnHeader"> =>
          row.kind === "turnHeader",
      );
    assert.ok(header);
    assert.deepEqual(header.fileChanges, {
      files: 1,
      additions: 1,
      deletions: 1,
      state: "active",
    });
    assert.equal(
      readFileSync(join(harness.projectRoot, "existing.txt"), "utf8"),
      "new content\n",
    );

    const result = await harness.runtime.rewindFiles(
      harness.sessionId,
      header.turnId,
    );
    assert.equal(result.applied, true);
    assert.equal(
      readFileSync(join(harness.projectRoot, "existing.txt"), "utf8"),
      "old content\n",
    );
  } finally {
    harness.dispose();
  }
});

test("TodoWrite 写入会话清单并随快照下发，TodoRead 能读回", async () => {
  const provider = scriptedProvider([
    [
      {
        type: "toolCall.start",
        toolCallId: "call_todo",
        toolName: "TodoWrite",
      },
      {
        type: "toolCall.input",
        toolCallId: "call_todo",
        input: {
          todos: [
            { content: "first", status: "in_progress", priority: "high" },
            { content: "second", status: "pending", priority: "low" },
          ],
        },
      },
      { type: "finish", reason: "toolUse" },
    ],
    [
      {
        type: "toolCall.start",
        toolCallId: "call_read_todo",
        toolName: "TodoRead",
      },
      { type: "toolCall.input", toolCallId: "call_read_todo", input: {} },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider);
  try {
    await harness.runtime.startTurn(harness.sessionId, "plan the work");

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.deepEqual(snapshot.todos, [
      { content: "first", status: "in_progress", priority: "high" },
      { content: "second", status: "pending", priority: "low" },
    ]);

    const readCall = provider.calls[2]?.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === "call_read_todo",
    );
    assert.ok(readCall);
    assert.match(String(readCall.content), /first/);
  } finally {
    harness.dispose();
  }
});

test("手动压缩保留最近一轮原文，文本附件在首轮和重建的请求中一致", async () => {
  const provider = scriptedProvider([
    [
      { type: "text.delta", text: "first answer" },
      { type: "finish", reason: "stop" },
    ],
    [{ type: "text.delta", text: "second answer" }, { type: "finish", reason: "stop" }],
    [
      {
        type: "text.delta",
        text: "<analysis>a</analysis><summary>MANUAL SUMMARY</summary>",
      },
      { type: "finish", reason: "stop" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider, {
    attachmentReader: {
      async readTextContent(ref) { return ref.id === "att_1" ? "attachment-sentinel" : null; },
      async readImageBase64() { return null; },
    },
  });
  try {
    await harness.runtime.startTurn(harness.sessionId, "hello");
    assert.deepEqual(await harness.runtime.compactNow(harness.sessionId), { compacted: false });
    await harness.runtime.startTurn(harness.sessionId, "read", [{
      id: "att_1", name: "note.txt", mediaType: "text/plain", sizeBytes: 19, kind: "text",
    }]);
    const original = provider.calls[1]?.messages.at(-1);
    assert.equal(original?.content, '<attached-file name="note.txt">\nattachment-sentinel\n</attached-file>\n\nread');
    const result = await harness.runtime.compactNow(harness.sessionId);
    assert.deepEqual(result, { compacted: true });

    const marker = harness.sessions
      .readRows(harness.sessionId)
      .find(
        (row): row is ConversationRowOf<"timelineMarker"> =>
          row.kind === "timelineMarker",
      );
    assert.ok(marker);
    assert.equal(marker.marker.origin, "manual");
    assert.equal(marker.marker.status, "success");
    assert.equal(marker.marker.summary, "MANUAL SUMMARY");
    await harness.runtime.startTurn(harness.sessionId, "continue");
    const messages = provider.calls[3]?.messages;
    assert.ok(messages);
    assert.match(String(messages[0]?.content), /MANUAL SUMMARY/);
    assert.deepEqual(messages.slice(1), [
      original,
      { role: "assistant", content: [{ type: "text", text: "second answer" }] },
      { role: "user", content: "continue" },
    ]);
    await harness.runtime.startTurn(harness.sessionId, "missing", [{
      id: "att_missing", name: "gone.txt", mediaType: "text/plain", sizeBytes: 1, kind: "text",
    }]);
    const failure = latestSnapshot(harness.runtime, harness.sessionId).control.lastError;
    assert.equal(failure?.code, "fault.attachmentUnavailable");
    assert.match(failure.message, /gone\.txt/);
    assert.equal(provider.calls.length, 4);
  } finally {
    harness.dispose();
  }
});

test("上下文接近窗口时自动压缩，summary 进入下一轮历史", async () => {
  const provider = scriptedProvider([
    [
      { type: "text.delta", text: "one" },
      { type: "usage", inputTokens: 199_000, outputTokens: 10 },
      { type: "finish", reason: "stop" },
    ],
    [
      { type: "text.delta", text: "two" },
      { type: "usage", inputTokens: 199_000, outputTokens: 10 },
      { type: "finish", reason: "stop" },
    ],
    [
      {
        type: "text.delta",
        text: "<analysis>done</analysis><summary>SUMMARY BODY</summary>",
      },
      { type: "finish", reason: "stop" },
    ],
    [
      { type: "text.delta", text: "three" },
      { type: "finish", reason: "stop" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider);
  try {
    await harness.runtime.startTurn(harness.sessionId, "first request");
    await harness.runtime.startTurn(harness.sessionId, "second request");

    // 第三次发送前触发压缩：第 3 次 provider 调用的消息里带压缩提示词。
    await harness.runtime.startTurn(harness.sessionId, "third request");
    const compactCall = provider.calls[2];
    assert.ok(compactCall);
    assert.ok(
      compactCall.messages.some(
        (message) =>
          message.role === "user" &&
          typeof message.content === "string" &&
          message.content.includes("compressing a coding-agent conversation"),
      ),
    );

    const mainCall = provider.calls[3];
    assert.ok(mainCall);
    assert.equal(mainCall.messages[0]?.role, "user");
    assert.match(String(mainCall.messages[0]?.content), /SUMMARY BODY/);
    await harness.runtime.startTurn(harness.sessionId, "fourth request");
    assert.deepEqual(provider.calls[4]?.messages.slice(0, 3), [
      mainCall.messages[0],
      { role: "user", content: "second request" },
      { role: "assistant", content: [{ type: "text", text: "two" }] },
    ]);

    const marker = harness.sessions
      .readRows(harness.sessionId)
      .find(
        (row): row is ConversationRowOf<"timelineMarker"> =>
          row.kind === "timelineMarker",
      );
    assert.ok(marker);
    assert.equal(marker.marker.status, "success");
    assert.equal(marker.marker.summary, "SUMMARY BODY");
    assert.ok(
      (marker.marker.tokensAfter ?? 0) < (marker.marker.tokensBefore ?? 0),
    );
  } finally {
    harness.dispose();
  }
});

test("工具轮越过阈值时只压缩历史，工具调用与结果完整保留", async () => {
  const provider = scriptedProvider([
    [{ type: "finish", reason: "stop" }],
    [{ type: "finish", reason: "stop" }],
    [
      { type: "toolCall.start", toolCallId: "count-once", toolName: "Read" },
      { type: "toolCall.input", toolCallId: "count-once", input: { file_path: "sample.txt" } },
      { type: "toolCall.end", toolCallId: "count-once" },
      { type: "usage", inputTokens: 165_999, outputTokens: 1 },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "text.delta", text: "<summary>old history</summary>" }, { type: "finish", reason: "stop" }],
    [{ type: "usage", inputTokens: 100, outputTokens: 9 }, { type: "finish", reason: "stop" }],
  ]);
  const h = await createHarness(provider);
  try {
    writeFileSync(join(h.projectRoot, "sample.txt"), "tool data");
    for (const text of ["old", "recent", "current"]) await h.runtime.startTurn(h.sessionId, text);
    assert.equal(provider.calls.length, 5);
    assert.equal(provider.calls[3]?.tools.length, 0);
    assert.equal(provider.calls[3]?.messages.some((m) => m.content === "current"), false);
    const main = provider.calls[4]!.messages;
    assert.match(String(main[0]?.content), /old history/);
    assert.ok(main.some((m) => m.content === "current"));
    assert.deepEqual(main.slice(-2).map((m) => m.role), ["assistant", "tool"]);
    assert.equal(main.at(-1)?.toolCallId, "count-once");
    assert.equal(h.sessions.readRows(h.sessionId).filter((row) => row.kind === "toolCall").length, 1);
    const usage = latestSnapshot(h.runtime, h.sessionId).usage;
    assert.equal(usage.contextWindow?.usedTokens, 109);
    assert.equal(usage.cumulative.inputTokens, 166_099);
    assert.equal(usage.contextWindow?.windowSource, "estimate");
    assert.deepEqual(h.sessions.readContextBaseline(h.sessionId), { usedTokens: 109, estimated: false });
  } finally { h.dispose(); }
});

for (const partial of [false, true]) {
  test(`超窗恢复只允许无输出请求重试一次，partial=${partial}`, async () => {
    let calls = 0;
    let summaries = 0;
    const provider: ModelProvider = {
      id: "mock", modelId: "mock-1",
      async *streamChat(params) {
        if (params.tools.length === 0) {
          summaries++;
          yield { type: "text.delta", text: "<summary>reduced</summary>" };
        } else if (++calls > 2) {
          if (partial) yield { type: "text.delta", text: "written" };
          throw new Error("context_length_exceeded");
        }
        yield { type: "finish", reason: "stop" };
      },
    };
    const h = await createHarness(provider);
    try {
      for (const text of ["old", "recent", "overflow"]) await h.runtime.startTurn(h.sessionId, text);
      assert.equal(summaries, partial ? 0 : 1);
      assert.equal(calls, partial ? 3 : 4);
      const snapshot = latestSnapshot(h.runtime, h.sessionId);
      assert.equal(snapshot.control.lastError?.code, "fault.contextExceeded");
      assert.equal(snapshot.rows.window.filter((row) => row.kind === "userInput").length, 3);
    } finally { h.dispose(); }
  });
}

test("切换模型时窗口与输出上限一起更新，排队消息仍用提交时的模型和档位", async () => {
  const provider = scriptedProvider([[{ type: "usage", inputTokens: 20, outputTokens: 5 }, { type: "finish", reason: "stop" }]]);
  const used: string[] = [];
  const h = await createHarness(provider, {
    createProvider(input) { used.push(`${input.modelId}/${input.reasoningLevel}`); return provider; },
    resolveModelLimits: (model) => model.modelId === "other"
      ? { contextWindow: 128_000, maxOutputTokens: 4096, windowSource: "provider" }
      : { contextWindow: 64_000, maxOutputTokens: 2048, windowSource: "catalog" },
  });
  try {
    const selection = { providerId: "mock", modelId: "mock-1", options: { reasoningLevel: "low" } };
    h.runtime.submit(h.sessionId, "queued", "queue", undefined, selection);
    h.sessions.patch(h.sessionId, { model: { providerId: "mock", modelId: "other" } });
    h.runtime.queue.setAutoDrain(h.sessionId, true);
    await waitFor(() => used.length === 1 && !h.runtime.isRunning(h.sessionId));
    assert.deepEqual(used, ["mock-1/low"]);
    assert.equal(provider.calls[0]?.maxTokens, 2048);
    const ctx = latestSnapshot(h.runtime, h.sessionId).usage.contextWindow;
    assert.equal(ctx?.usedTokens, 25);
    assert.equal(ctx?.maxTokens, 128_000);
    assert.equal(ctx?.autoCompactThresholdTokens, 110_904);
    assert.equal(ctx?.windowSource, "provider");
  } finally { h.dispose(); }
});

test("手动压缩期间收到新输入，迟到的摘要不能覆盖历史", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const provider: ModelProvider = {
    id: "mock", modelId: "mock",
    async *streamChat(params) {
      if (params.tools.length === 0) {
        started.resolve();
        await release.promise;
        yield { type: "text.delta", text: "<summary>STALE</summary>" };
      }
      yield { type: "finish", reason: "stop" };
    },
  };
  const harness = await createHarness(provider);
  let compact: Promise<{ compacted: boolean }> | undefined;
  try {
    await harness.runtime.startTurn(harness.sessionId, "old");
    await harness.runtime.startTurn(harness.sessionId, "recent");
    compact = harness.runtime.compactNow(harness.sessionId);
    await started.promise;
    await assert.rejects(harness.runtime.compactNow(harness.sessionId), /session.busy/);
    await harness.runtime.startTurn(harness.sessionId, "new input");
    release.resolve();
    assert.deepEqual(await compact, { compacted: false });
    const marker = harness.sessions.readRows(harness.sessionId).find((row) => row.kind === "timelineMarker");
    assert.equal(marker?.marker.status, "cancelled");
  } finally {
    release.resolve();
    await compact;
    harness.dispose();
  }
});

test("未读标记：重复标记保留首个 unreadAt，清除只清标记不动 updatedAt", async () => {
  const harness = await createHarness(scriptedProvider([]));
  try {
    const before = harness.sessions.findById(harness.sessionId);
    assert.ok(before);
    assert.equal(before.unreadAt, null);

    const marked = harness.sessions.patch(harness.sessionId, { unread: true });
    assert.ok(marked.unreadAt !== null);
    assert.equal(
      marked.updatedAt,
      before.updatedAt,
      "标记未读不改列表排序时间",
    );

    const markedAgain = harness.sessions.patch(harness.sessionId, {
      unread: true,
    });
    assert.equal(markedAgain.unreadAt, marked.unreadAt, "重复标记不刷新时间戳");

    const cleared = harness.sessions.patch(harness.sessionId, {
      unread: false,
    });
    assert.equal(cleared.unreadAt, null);
    assert.equal(cleared.updatedAt, before.updatedAt);
  } finally {
    harness.dispose();
  }
});

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("microcompact：清理旧工具结果并跨轮持久化，行经 row.upserted 更新", async () => {
  const provider = scriptedProvider([
    // 第 1 轮：两次 Read，中间夹一段正文 —— 历史水合按 assistant 消息分组，
    // 这样两个工具结果才会落在两个组里（microcompact 按 assistant 轮分组）。
    [
      { type: "toolCall.start", toolCallId: "call_1", toolName: "Read" },
      {
        type: "toolCall.delta",
        toolCallId: "call_1",
        inputTextDelta: '{"file_path":"big.txt"}',
      },
      { type: "toolCall.end", toolCallId: "call_1" },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "先看了一遍。" },
      { type: "toolCall.start", toolCallId: "call_2", toolName: "Read" },
      {
        type: "toolCall.delta",
        toolCallId: "call_2",
        inputTextDelta: '{"file_path":"big.txt"}',
      },
      { type: "toolCall.end", toolCallId: "call_2" },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "第一轮完成" },
      { type: "finish", reason: "stop" },
    ],
    // 第 2 轮：历史达到阈值，模型请求前清理最旧的组。
    [
      { type: "text.delta", text: "第二轮完成" },
      { type: "finish", reason: "stop" },
    ],
    // 第 3 轮：验证持久化效果 —— 水合历史里 call_1 已经是占位符。
    [
      { type: "text.delta", text: "第三轮完成" },
      { type: "finish", reason: "stop" },
    ],
  ]);
  const harness = await createHarness(provider, {
    microcompactPolicy: {
      enabled: true,
      thresholdTokens: 100,
      keepRecentToolResults: 1,
    },
  });
  writeFileSync(
    join(harness.projectRoot, "big.txt"),
    "r".repeat(3_000),
    "utf8",
  );
  try {
    await harness.runtime.startTurn(harness.sessionId, "读大文件");
    await harness.runtime.startTurn(harness.sessionId, "再看看");
    await harness.runtime.startTurn(harness.sessionId, "最后确认");

    // 第 2 轮的第一次模型请求（第 4 次调用）：call_1 的结果已是占位符，
    // call_2（保留组）原样；当前轮用户输入在末尾。
    const turn2Messages = provider.calls[3]?.messages ?? [];
    const cleared = turn2Messages.find(
      (message) => message.toolCallId === "call_1",
    );
    const kept = turn2Messages.find(
      (message) => message.toolCallId === "call_2",
    );
    assert.equal(cleared?.content, MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE);
    assert.ok(String(kept?.content).includes("rrr"));
    assert.equal(turn2Messages.at(-1)?.content, "再看看");

    // 跨轮持久化（ZCode messageHistory.replaceMessages 同效果）：
    // 被清理的行在库里就是占位符，保留行原样。
    const rows = harness.sessions.readRows(harness.sessionId);
    const row1 = rows.find(
      (row) => row.kind === "toolCall" && row.toolCallId === "call_1",
    );
    const row2 = rows.find(
      (row) => row.kind === "toolCall" && row.toolCallId === "call_2",
    );
    assert.equal(
      row1 && "output" in row1 ? row1.output?.text : undefined,
      MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
    );
    assert.ok(
      (row2 && "output" in row2 ? (row2.output?.text ?? "") : "").includes(
        "rrr",
      ),
    );

    // 行更新经 row.upserted 广播，订阅端（UI）能立刻看到占位文本。
    const upserted = harness.frames.some(
      (frame) =>
        frame.payload.kind === "deltas" &&
        frame.payload.deltas.some(
          (delta) =>
            delta.op === "row.upserted" &&
            delta.row.kind === "toolCall" &&
            delta.row.toolCallId === "call_1" &&
            delta.row.output?.text === MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
        ),
    );
    assert.ok(upserted, "cleared row must be broadcast as row.upserted");

    // 第 3 轮的请求直接从持久化行水合出占位符（本轮没有再触发清理），
    // 证明持久化生效而不是每轮重复清理。
    const turn3Messages = provider.calls[4]?.messages ?? [];
    const hydrated = turn3Messages.find(
      (message) => message.toolCallId === "call_1",
    );
    assert.equal(hydrated?.content, MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE);

    const snapshot = latestSnapshot(harness.runtime, harness.sessionId);
    assert.equal(snapshot.control.phase, "completedSuccess");
  } finally {
    harness.dispose();
  }
});
