import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import { parseSubagentMarkdown, serializeSubagentMarkdown } from "@vela/shared";
import { toRuntimeAgentProfile, type AgentProfile } from "../src/subagent/profiles.js";
import type { ConversationRowOf, SubagentCompletionNotification } from "@vela/shared";
import {
  ProjectRepository,
  SessionRepository,
  SessionRuntime,
  SubagentService,
} from "@vela/services/node";
import type {
  ModelProvider,
  StreamChatParams,
  StreamEvent,
} from "@vela/agent-core";

/**
 * 子代理 runner 端到端测试（对齐 ZCode child session 语义）。
 *
 * 覆盖：
 * - child 是真实 `subagent_child` 会话（父会话/项目/模型继承，parent_session_id 落库）；
 * - 侧栏列表与 upsert 事件都不含 auxiliary 会话；
 * - child 工具面剔除 Agent/Task（禁止嵌套），Explore profile 收敛到只读 allowlist；
 * - 完成通知 = `<task-notification>` 文本，经 enqueueBackgroundResult 以
 *   `backgroundResult` 轮进入父会话；
 * - output.txt / metadata.json 落在 `<agentsDir>/<parentSessionId>/<agentId>/`。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-subagent-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

function scriptedProvider(
  rounds: StreamEvent[][],
): ModelProvider & { calls: StreamChatParams[] } {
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

interface Harness {
  runtime: SessionRuntime;
  service: SubagentService;
  sessions: SessionRepository;
  parentSessionId: string;
  projectRoot: string;
  agentsDir: string;
  notifications: SubagentCompletionNotification[];
  dispose(): void;
}

async function createHarness(provider: ModelProvider, profiles?: AgentProfile[]): Promise<Harness> {
  const unique = randomUUID();
  const database = await openDatabase(join(dir, "db-" + unique + ".sqlite"));
  const projects = new ProjectRepository(database.db, database.sqlite);
  const sessions = new SessionRepository(database.db, database.sqlite);

  const projectRoot = join(dir, "ws-" + unique);
  const agentsDir = join(dir, "agents-" + unique);
  mkdirSync(projectRoot, { recursive: true });
  const project = projects.add({ rootPath: projectRoot });
  const parent = sessions.create({
    projectId: project.id,
    model: { providerId: "mock", modelId: "mock-1" },
  });

  const service = new SubagentService({ sessions, agentsDir, listProfiles: profiles && (async () => profiles) });
  const runtime = new SessionRuntime({
    sessions,
    projects,
    createProvider: () => provider,
    resolveProviderConfig: () => ({ baseUrl: null, apiKey: null, kind: "mock" }),
    subagentPort: service,
  });
  service.bindRuntime(runtime);

  const notifications: SubagentCompletionNotification[] = [];
  service.onCompletion((notification) => {
    notifications.push(notification);
    runtime.enqueueBackgroundResult(
      notification.parentSessionId,
      notification.text,
    );
  });

  return {
    runtime,
    service,
    sessions,
    parentSessionId: parent.id,
    projectRoot,
    agentsDir,
    notifications,
    dispose: () => {
      void service.close();
      runtime.dispose();
      database.close();
    },
  };
}

/** 轮询等条件成立（后台执行没有可 await 的句柄）。 */
async function waitFor(
  predicate: () => boolean,
  label: string,
  timeoutMs = 8000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("subagent runs in a real child session and notifies the parent", async () => {
  const provider = scriptedProvider([
    // child 轮：一次正文。
    [
      { type: "text.delta", text: "Found 3 matches in src/index.ts." },
      { type: "finish", reason: "stop" },
    ],
    // 父会话收到后台通知后开的新轮（backgroundResult）：只回一句收尾。
    [
      { type: "text.delta", text: "Noted." },
      { type: "finish", reason: "stop" },
    ],
  ]);
  const harness = await createHarness(provider);
  try {
    const identity = await harness.service.start({
      parentSessionId: harness.parentSessionId,
      parentToolCallId: "call_1",
      agentType: "Explore",
      description: "find matches",
      prompt: "Search for matches",
      workingDirectory: harness.projectRoot,
      parentToolNames: [],
      permissionMode: "build",
    });

    // child 是真实会话行：kind/parent 落库，模型继承父会话。
    const child = harness.sessions.findById(identity.childSessionId);
    assert.ok(child, "child session must exist");
    assert.equal(child.sessionKind, "subagent_child");
    assert.equal(child.parentSessionId, harness.parentSessionId);
    const parentRow = harness.sessions.findById(harness.parentSessionId)!;
    assert.equal(child.projectId, parentRow.projectId);
    assert.deepEqual(child.model, parentRow.model);
    // 标题 = description（ZCode lifecycle 同语义）。
    assert.equal(child.title, "find matches");

    // 照 ZCode：父会话写 subagent 行（镜像事件进事件日志），按 parentToolCallId
    // 与 Agent 工具行配对；start 时为 running，终态由 finishTask 更新。
    await waitFor(
      () =>
        harness.sessions
          .readRows(harness.parentSessionId)
          .some((row) => row.kind === "subagent" && row.parentToolCallId === "call_1"),
      "subagent row in parent",
    );
    const startedSubagentRow = harness.sessions
      .readRows(harness.parentSessionId)
      .find(
        (row): row is ConversationRowOf<"subagent"> =>
          row.kind === "subagent" && row.parentToolCallId === "call_1",
      );
    assert.ok(startedSubagentRow);
    assert.equal(startedSubagentRow.subagentType, "Explore");
    assert.equal(startedSubagentRow.childSessionId, identity.childSessionId);
    assert.equal(startedSubagentRow.status, "running");

    // 侧栏列表不出现 auxiliary 会话。
    const listed = harness.sessions.list({ projectId: child.projectId });
    assert.equal(
      listed.some((session) => session.id === child.id),
      false,
      "subagent_child must be excluded from the task list",
    );

    await waitFor(
      () => harness.notifications.length > 0,
      "completion notification",
    );
    const notification = harness.notifications[0]!;
    assert.equal(notification.parentSessionId, harness.parentSessionId);
    assert.equal(notification.status, "completed");
    assert.equal(notification.toolUseId, "call_1");
    assert.match(notification.text, /<task-notification>/);
    assert.match(notification.text, /<task-id>agent_/);
    assert.match(notification.text, /<tool-use-id>call_1<\/tool-use-id>/);
    assert.match(notification.text, /<status>completed<\/status>/);
    assert.match(notification.text, /"find matches" finished/);
    assert.match(notification.text, /Found 3 matches in src\/index\.ts\./);

    // subagent 行终态由 finishTask 更新为 success（ZCode 镜像事件翻终态）。
    await waitFor(
      () =>
        harness.sessions
          .readRows(harness.parentSessionId)
          .some(
            (row) =>
              row.kind === "subagent" &&
              row.parentToolCallId === "call_1" &&
              row.status === "success",
          ),
      "subagent row settled to success",
    );

    // 输出目录：output.txt + metadata.json（ZCode 同布局）。
    const agentDir = join(
      harness.agentsDir,
      harness.parentSessionId,
      notification.taskId,
    );
    await waitFor(
      () => existsSync(join(agentDir, "output.txt")),
      "output.txt written",
    );
    assert.equal(
      readFileSync(join(agentDir, "output.txt"), "utf8"),
      "Found 3 matches in src/index.ts.",
    );
    const metadata = JSON.parse(
      readFileSync(join(agentDir, "metadata.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(metadata.status, "completed");
    assert.equal(metadata.childSessionId, identity.childSessionId);

    // 完成通知以 backgroundResult 轮进入父会话（不是 userInput）。
    await waitFor(
      () =>
        harness.sessions
          .readRows(harness.parentSessionId)
          .some((row) => row.kind === "turnHeader" && row.origin === "backgroundResult"),
      "backgroundResult turn in parent",
    );
    const parentRows = harness.sessions.readRows(harness.parentSessionId);
    const backgroundHeader = parentRows.find(
      (row): row is ConversationRowOf<"turnHeader"> =>
        row.kind === "turnHeader" && row.origin === "backgroundResult",
    );
    assert.ok(backgroundHeader);
    const backgroundInput = parentRows.find(
      (row) => row.kind === "userInput" && row.turnId === backgroundHeader.turnId,
    ) as ConversationRowOf<"userInput"> | undefined;
    assert.ok(backgroundInput, "notification text must be persisted as the turn input");
    assert.match(backgroundInput.text, /<task-notification>/);
  } finally {
    harness.dispose();
  }
});

test("child tool surface excludes Agent/Task and honours the Explore allowlist", async () => {
  const provider = scriptedProvider([
    [{ type: "text.delta", text: "no tools needed" }, { type: "finish", reason: "stop" }],
    [{ type: "text.delta", text: "ok" }, { type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider);
  try {
    await harness.service.start({
      parentSessionId: harness.parentSessionId,
      parentToolCallId: "call_2",
      agentType: "Explore",
      description: "readonly sweep",
      prompt: "sweep",
      workingDirectory: harness.projectRoot,
      parentToolNames: [],
      permissionMode: "build",
    });
    await waitFor(() => harness.notifications.length > 0, "notification");
    // 第一次 streamChat 是 child 轮：看它拿到的工具清单。
    const childCall = provider.calls[0]!;
    const childTools = (childCall.tools ?? []).map((tool) => tool.name);
    assert.ok(childTools.length > 0);
    // 禁止嵌套 + Explore allowlist（只读工具集合）。
    for (const forbidden of ["Agent", "Task", "Write", "Edit"]) {
      assert.equal(
        childTools.includes(forbidden),
        false,
        `${forbidden} must not be available to the child`,
      );
    }
    for (const allowed of ["Read", "Grep", "Glob"]) {
      assert.equal(
        childTools.includes(allowed),
        true,
        `${allowed} must be available to Explore`,
      );
    }
  } finally {
    harness.dispose();
  }
});

test("stopTask cancels the child and reports a killed task", async () => {
  // child 轮被 abort：provider 观察到 signal 后抛错（真实 provider 同路径）。
  let childStarted = false;
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(params: StreamChatParams): AsyncIterable<StreamEvent> {
      if (!childStarted) {
        childStarted = true;
        yield { type: "text.delta", text: "working..." };
        await new Promise((_resolve, reject) => {
          params.signal?.addEventListener("abort", () => {
            // 真实适配器抛的是 name=AbortError 的错误（isAbort 按 name 判定），
            // 用普通 Error 会被分组成 fault.turnFailed 而不是"被停止"。
            const aborted = new Error("Aborted");
            aborted.name = "AbortError";
            reject(aborted);
          });
        });
        return;
      }
      yield { type: "text.delta", text: "ok" };
      yield { type: "finish", reason: "stop" };
    },
  };
  const harness = await createHarness(provider);
  try {
    const identity = await harness.service.start({
      parentSessionId: harness.parentSessionId,
      parentToolCallId: "call_3",
      agentType: "general-purpose",
      description: "long job",
      prompt: "run",
      workingDirectory: harness.projectRoot,
      parentToolNames: [],
      permissionMode: "build",
    });
    await waitFor(() => childStarted, "child turn started");

    // 等 child 轮真正进入"运行中"再停（否则 stop 会打在已结束的轮上）。
    await waitFor(
      () => harness.runtime.isRunning(identity.childSessionId),
      "child turn running",
    );
    await harness.service.stopTask(identity.agentId, { initiator: "user" });
    await waitFor(
      () => harness.notifications.length > 0,
      "killed notification",
    );
    const notification = harness.notifications[0]!;
    assert.equal(notification.status, "killed");
    assert.match(notification.text, /was stopped by user/);
  } finally {
    harness.dispose();
  }
});

test("general-purpose keeps write tools but never the dispatch tools", async () => {
  const provider = scriptedProvider([
    [{ type: "text.delta", text: "done" }, { type: "finish", reason: "stop" }],
    [{ type: "text.delta", text: "ok" }, { type: "finish", reason: "stop" }],
  ]);
  const harness = await createHarness(provider);
  try {
    await harness.service.start({
      parentSessionId: harness.parentSessionId,
      parentToolCallId: "call_4",
      agentType: "general-purpose",
      description: "general work",
      prompt: "do work",
      workingDirectory: harness.projectRoot,
      parentToolNames: [],
      permissionMode: "build",
    });
    await waitFor(() => harness.notifications.length > 0, "notification");
    const childTools = (provider.calls[0]!.tools ?? []).map((tool) => tool.name);
    assert.equal(childTools.includes("Agent"), false);
    assert.equal(childTools.includes("Task"), false);
    assert.equal(childTools.includes("Write"), true);
    assert.equal(childTools.includes("Edit"), true);
  } finally {
    harness.dispose();
  }
});

test("saved custom tool rules reach the child provider, including an explicit empty allowlist", async () => {
  for (const allowed of [[], ["*"]]) {
    const content = serializeSubagentMarkdown({
      name: "reviewer", description: "Review", systemPrompt: "Review the project.",
      tools: allowed, disallowedTools: ["Write"],
    });
    const parsed = parseSubagentMarkdown({ content, path: "/profiles/reviewer.md", scope: "user" });
    const profile = toRuntimeAgentProfile(parsed.agent!)!;
    const provider = scriptedProvider([
      [{ type: "text.delta", text: "Reviewed." }, { type: "finish", reason: "stop" }],
      [{ type: "text.delta", text: "Received." }, { type: "finish", reason: "stop" }],
    ]);
    const harness = await createHarness(provider, [profile, { ...profile, name: "legacy", disallowedTools: ["Bash(git:*)"] }]);
    try {
      const request = {
        parentSessionId: harness.parentSessionId, parentToolCallId: "review",
        agentType: "reviewer", description: "review", prompt: "review",
        workingDirectory: harness.projectRoot, parentToolNames: [], permissionMode: "build" as const,
      };
      await assert.rejects(harness.service.start({ ...request, agentType: "legacy" }), /disallowedTools/);
      await assert.rejects(harness.service.start({ ...request, agentType: "missing" }));
      await harness.service.start(request);
      await waitFor(() => harness.notifications.length > 0, "review completed");
      const names = (provider.calls[0]!.tools ?? []).map((tool) => tool.name);
      if (!allowed.length) assert.deepEqual(names, []);
      else {
        assert.ok(names.includes("Read"));
        assert.ok(!names.includes("Write"));
      }
    } finally {
      harness.dispose();
    }
  }
});
