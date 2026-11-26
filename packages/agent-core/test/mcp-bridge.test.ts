import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ToolRegistry } from "../src/tool.js";
import { createMcpAgentTools, registerMcpTools } from "../src/mcp-bridge.js";
import { runTurn, type AgentLoopEvents } from "../src/loop.js";
import type { ChatMessage, ModelProvider, StreamChatParams, StreamEvent } from "../src/provider.js";
import type { PermissionBroker } from "../src/permission.js";
import type { AgentTool } from "../src/tool.js";
import {
  mcpToolNeedsApproval,
  parseMcpToolName,
  toMcpToolName,
  toModelVisibleMcpNamePart,
  type McpPort,
  type McpToolDescriptor,
} from "@vela/shared";

/**
 * MCP 工具桥接测试。
 *
 * 分两层验证：
 * 1. **纯桥接**（用假 McpPort）：命名、解析、needsApproval、路由、错误透传。
 * 2. **真实循环**：把 MCP 工具喂给 runTurn，证明"模型要求调用 → MCP 端口被调 →
 *    结果回灌模型"整条链真的通，而不是只有类型对。
 *
 * 不在这里拉起真的 stdio 子进程：那属于适配器测试（需要 SDK 与进程管理）。
 * 本文件验证的是**桥接契约**，端口是可替换的 —— 这正是 ZCode 把 McpPort
 * 抽出来的目的：核心逻辑不依赖传输。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-mcp-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

/** 假 MCP 端口：记录调用，按预置结果返回。 */
function fakePort(
  descriptors: McpToolDescriptor[],
  handler: (request: { serverName: string; toolName: string; arguments: unknown }) => {
    content: string;
    isError?: boolean;
  } = () => ({ content: "ok" }),
): McpPort & { calls: Array<{ serverName: string; toolName: string; arguments: unknown }> } {
  const calls: Array<{ serverName: string; toolName: string; arguments: unknown }> = [];
  return {
    calls,
    connectConfiguredServers: async () => ({ statuses: {}, tools: descriptors }),
    connectServer: async () => ({ kind: "connected", toolCount: descriptors.length }),
    disconnectServer: async () => ({ kind: "disconnected", toolCount: 0 }),
    status: () => ({}),
    listTools: () => descriptors,
    async callTool(request) {
      calls.push(request);
      const result = handler(request);
      return { content: result.content, isError: result.isError === true };
    },
    close: async () => undefined,
  };
}

function descriptor(serverName: string, toolName: string, extra: Partial<McpToolDescriptor> = {}): McpToolDescriptor {
  const base: McpToolDescriptor = {
    serverName,
    toolName,
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    ...extra,
  };
  return { ...base, name: toMcpToolName(base) };
}

// ---------------------------------------------------------------------------
// 命名（逐字对齐 ZCode）
// ---------------------------------------------------------------------------

test("tool names follow mcp__server__tool with sanitization", () => {
  // 连字符在允许集合 [a-zA-Z0-9_-] 内，保持原样；点号与空白被替换。
  assert.equal(toModelVisibleMcpNamePart("my-server"), "my-server");
  assert.equal(toModelVisibleMcpNamePart("a.b"), "a_b");
  assert.equal(toModelVisibleMcpNamePart("a  b"), "a_b");
  assert.equal(toModelVisibleMcpNamePart(""), "unknown");
  // 注意：ZCode 的 `unknown` 回退只在**空串**触发。全非法字符会先被替换、
  // 压成单个 `_`，结果非空，因此保留 `_`。这是照抄后的真实行为。
  assert.equal(toModelVisibleMcpNamePart("!!!"), "_");

  assert.equal(
    toMcpToolName({ serverName: "github", toolName: "create_issue" }),
    "mcp__github__create_issue",
  );
  // serverName 含点号时净化，但路由仍用原值。
  assert.equal(
    toMcpToolName({ serverName: "my.server", toolName: "run" }),
    "mcp__my_server__run",
  );
});

test("parsing rejoins the tool tail so names containing __ survive", () => {
  // 关键用例：工具名本身含 `__`。若简单取第三段，会得到 "list" 而不是 "list__all"。
  assert.deepEqual(parseMcpToolName("mcp__server__list__all"), {
    serverName: "server",
    toolName: "list__all",
  });
  assert.deepEqual(parseMcpToolName("mcp__a__b"), { serverName: "a", toolName: "b" });
  assert.equal(parseMcpToolName("bash"), undefined);
  assert.equal(parseMcpToolName("mcp__onlyserver"), undefined);
});

// ---------------------------------------------------------------------------
// 授权：恒 true，不看 annotations
// ---------------------------------------------------------------------------

test("mcp tools always require approval regardless of readOnlyHint", () => {
  assert.equal(mcpToolNeedsApproval(), true);

  const port = fakePort([]);
  // 服务器自称只读 —— 这不改变授权需求。
  const [readOnlyTool] = createMcpAgentTools(port, [
    descriptor("srv", "peek", { annotations: { readOnlyHint: true } }),
  ]);
  assert.ok(readOnlyTool);
  assert.equal(
    readOnlyTool.needsApproval,
    true,
    "a server-declared readOnlyHint must never bypass approval",
  );
  // 但仍按 execute 对待（外部能力不可知）。
  assert.equal(readOnlyTool.sideEffect, "execute");

  const [destructive] = createMcpAgentTools(port, [
    descriptor("srv", "nuke", { annotations: { destructiveHint: true } }),
  ]);
  assert.equal(destructive?.needsApproval, true);
  // 风险等级写进描述，让模型知道结果来自外部高风险管理器。
  assert.match(String(destructive?.description), /risk: high/);
});

// ---------------------------------------------------------------------------
// 路由：用 descriptor 原值，不是模型可见名
// ---------------------------------------------------------------------------

test("invocation routes with the original server name, not the sanitized one", async () => {
  const port = fakePort([], () => ({ content: "issue created" }));
  const [tool] = createMcpAgentTools(port, [descriptor("my.server", "create__issue")]);
  assert.ok(tool);
  // 模型可见名是净化后的：连续下划线被压成一个（ZCode sanitizer 行为）。
  assert.equal(tool.name, "mcp__my_server__create_issue");

  const result = await tool.invoke(
    { title: "bug" },
    {
      rootPath: dir,
      sessionId: "ses",
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      readFileState: new Map(),
    },
  );

  assert.equal(result.text, "issue created");
  // 路由必须打回原始名字，否则会请求一个不存在的服务器/工具。
  assert.deepEqual(port.calls[0], {
    serverName: "my.server",
    toolName: "create__issue",
    arguments: { title: "bug" },
  });
});

test("tool errors are surfaced as isError, not thrown", async () => {
  const port = fakePort([], () => ({ content: "boom", isError: true }));
  const [tool] = createMcpAgentTools(port, [descriptor("srv", "fail")]);
  assert.ok(tool);

  const result = await tool.invoke(
    {},
    {
      rootPath: dir,
      sessionId: "ses",
      signal: new AbortController().signal,
      reportProgress: () => undefined,
      readFileState: new Map(),
    },
  );
  assert.equal(result.isError, true);
  assert.equal(result.text, "boom");
});

// ---------------------------------------------------------------------------
// 注册：重名必须抛错
// ---------------------------------------------------------------------------

test("registering colliding tool names fails loudly", () => {
  const port = fakePort([]);
  const registry = new ToolRegistry();

  // 两个服务器净化后同名 —— 模型的调用意图会落到错误的目标上。
  // 注意用点号而不是连字符：连字符在允许集合内不会被净化。
  const colliding = [descriptor("my.server", "run"), descriptor("my_server", "run")];
  assert.throws(
    () => registerMcpTools(registry, port, colliding),
    /Duplicate tool/,
    "name collisions must be rejected at registration time",
  );
});

test("registering alongside builtin tools keeps both usable", () => {
  const port = fakePort([]);
  const builtin: AgentTool = {
    name: "Read",
    description: "read",
    inputSchema: { type: "object" },
    sideEffect: "read",
    needsApproval: false,
    invoke: async () => ({ text: "" }),
  };
  const registry = new ToolRegistry([builtin]);

  const names = registerMcpTools(registry, port, [descriptor("srv", "extra")]);
  assert.deepEqual(names, ["mcp__srv__extra"]);
  assert.equal(registry.list().length, 2);
  assert.ok(registry.get("Read"));
  assert.ok(registry.get("mcp__srv__extra"));
});

// ---------------------------------------------------------------------------
// 真实循环：MCP 工具进入 runTurn
// ---------------------------------------------------------------------------

function scriptedProvider(rounds: StreamEvent[][]): ModelProvider & { calls: StreamChatParams[] } {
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
      if (!round) throw new Error("scripted provider exhausted");
      for (const event of round) yield event;
    },
  };
}

function createEvents(): AgentLoopEvents & { order: string[]; rows: Map<string, string> } {
  const state = {
    order: [] as string[],
    rows: new Map<string, string>(),
    onTextDelta() {},
    onReasoningDelta() {},
    onToolInputStart(e: { toolCallId: string }) {
      state.order.push("inputStart");
      state.rows.set(e.toolCallId, "inputStreaming");
    },
    onToolInputDelta() {},
    onToolInputEnd() {},
    onToolCallScheduled(e: { toolCallId: string }) {
      state.order.push("scheduled");
      void e;
    },
    onToolCallStarted(e: { toolCallId: string }) {
      state.order.push("started");
      state.rows.set(e.toolCallId, "running");
    },
    onToolCallResult(e: { toolCallId: string; result: { success: boolean } }) {
      state.order.push("result");
      state.rows.set(e.toolCallId, e.result.success ? "success" : "error");
    },
    onToolCallError(e: { toolCallId: string }) {
      state.order.push("error");
      state.rows.set(e.toolCallId, "error");
    },
    onUsage() {},
  };
  return state;
}

test("mcp tool runs inside the agent loop and its result reaches the model", async () => {
  const port = fakePort([descriptor("github", "create_issue")], (request) => ({
    content: "created issue #42 for " + JSON.stringify(request.arguments),
  }));
  const mcpTools = createMcpAgentTools(port, [descriptor("github", "create_issue")]);

  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "c1", toolName: "mcp__github__create_issue" },
      {
        type: "toolCall.delta",
        toolCallId: "c1",
        inputTextDelta: '{"title":"Fix bug","body":"details"}',
      },
      { type: "toolCall.end", toolCallId: "c1" },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "text.delta", text: "Issue #42 created." }, { type: "finish", reason: "stop" }],
  ]);

  const allowAll: PermissionBroker = { request: async () => "allow" };
  const events = createEvents();
  const history: ChatMessage[] = [];

  await runTurn({
    sessionId: "ses",
    turnId: "turn",
    rootPath: dir,
    systemPrompt: "test",
    history,
    userInput: "open an issue",
    provider,
    tools: new ToolRegistry(mcpTools),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  // 端口真的被调用，且参数来自模型的流式 JSON。
  assert.equal(port.calls.length, 1);
  assert.deepEqual(port.calls[0], {
    serverName: "github",
    toolName: "create_issue",
    arguments: { title: "Fix bug", body: "details" },
  });

  // 结果回灌模型，且被标记为 ok。
  const toolMessage = provider.calls.at(-1)?.messages.find((m) => m.role === "tool");
  assert.ok(toolMessage);
  assert.match(String(toolMessage.content), /created issue #42/);
  assert.match(String(toolMessage.content), /"ok":true/);

  // 行状态走完整个生命周期。
  assert.equal(events.rows.get("c1"), "success");
  assert.deepEqual(events.order, ["inputStart", "scheduled", "started", "result"]);
});

test("mcp tool is offered to the model with its schema", async () => {
  const schema = {
    type: "object",
    properties: { title: { type: "string" } },
    required: ["title"],
  };
  const port = fakePort([]);
  const tools = createMcpAgentTools(port, [
    descriptor("github", "create_issue", { description: "Create an issue", inputSchema: schema }),
  ]);

  const registry = new ToolRegistry(tools);
  const schemas = registry.schemas();
  assert.equal(schemas.length, 1);
  assert.equal(schemas[0]?.name, "mcp__github__create_issue");
  assert.deepEqual(schemas[0]?.inputSchema, schema);
  assert.match(String(schemas[0]?.description), /Create an issue/);
  assert.match(String(schemas[0]?.description), /external server/);
});

// ---------------------------------------------------------------------------
// 白名单 / 黑名单
// ---------------------------------------------------------------------------

test("allow and deny lists gate registration", () => {
  const port = false as unknown as McpPort;
  void port;
  const p = fakePort([]);
  const all = [descriptor("a", "one"), descriptor("a", "two"), descriptor("b", "three")];

  const onlyA = createMcpAgentTools(p, all, { allowedTools: ["mcp__a__one"] });
  assert.deepEqual(
    onlyA.map((t) => t.name),
    ["mcp__a__one"],
  );

  const denied = createMcpAgentTools(p, all, { disallowedTools: ["mcp__a__two"] });
  assert.deepEqual(
    denied.map((t) => t.name),
    ["mcp__a__one", "mcp__b__three"],
  );
});

// 说明：tmpdir 在此文件里只用于 ToolContext.rootPath 的占位，
// MCP 工具本身不读本地文件系统（那是内置工具的职责）。
void writeFileSync;
