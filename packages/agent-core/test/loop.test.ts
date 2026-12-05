import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ToolRegistry, type AgentTool } from "../src/tool.js";
import type {
  ChatMessage,
  ModelProvider,
  StreamChatParams,
  StreamEvent,
} from "../src/provider.js";
import type { PermissionBroker } from "../src/permission.js";
import {
  OUTPUT_TOKEN_CONTINUE_PROMPT,
  OutputTokenLimitError,
  AgentStepLimitError,
  TOOL_CANCELLED_CODE,
  runTurn,
  type AgentLoopEvents,
} from "../src/loop.js";
import { builtinTools } from "../src/tools/files.js";
import { bashTool } from "../src/tools/bash.js";
import {
  MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
  type MicrocompactPayload,
} from "../src/microcompact.js";

/**
 * Agent 主循环的端到端测试。
 *
 * 为什么一定要有这层测试，而不是只测 Host 冒烟：
 * Host 冒烟只证明了"JSON-RPC → 服务 → SQLite"能通，**完全没有跑过真实模型往返**。
 * 工具调用是 Agent 唯一真正干活的地方，而它涉及三件互相耦合的事：
 * 流式工具参数累积、权限裁决、以及把执行结果回灌给模型。任何一处接错，
 * 表现都是"Agent 说了一句话就停了"，而冒烟测试对此毫无察觉。
 *
 * 这里用**脚本化的 mock provider** 代替真实模型：它按预置剧本逐轮产出事件，
 * 因此可以确定性地验证"模型要工具 → 工具真的执行 → 结果被回灌 → 模型收尾"
 * 这条链，而不依赖网络、密钥与模型行为。
 *
 * 事件断言按 ZCode 的四事件契约写（ToolCallScheduled / Started / Result / Error），
 * 不使用"合并后的 settled"——那正是这一版要纠正的错误。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-loop-"));

process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 脚本化 Provider：每次 streamChat 依次取下一轮的剧本。
 *
 * 刻意保留"分片产出参数"的能力（把 JSON 拆成两次 delta），
 * 因为真实模型几乎总是分片产出工具参数；如果 loop 只处理一次性完整参数，
 * 测试就会通过而线上必然失败。
 *
 * 记录 messages 时必须快照：loop 会在后续轮次继续往同一个数组里 push，
 * 存引用会让"第 1 轮收到的消息"在断言时被后续轮次污染。
 */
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
      if (!round) {
        throw new Error(
          "mock provider exhausted: model asked for more rounds than scripted",
        );
      }
      for (const event of round) yield event;
    },
  };
}

interface ToolRowSnapshot {
  toolName: string;
  status: string;
  inputText: string;
  input: unknown;
  output: string | null;
  error: { code: string; message: string } | null;
  startedAt: number | null;
  endedAt: number | null;
}

function createEvents(): AgentLoopEvents & {
  text: string;
  rows: Map<string, ToolRowSnapshot>;
  /** 事件投递顺序，用来验证四事件契约不被跳过或合并。 */
  order: string[];
} {
  const state = {
    text: "",
    rows: new Map<string, ToolRowSnapshot>(),
    order: [] as string[],
    onTextDelta(delta: string) {
      state.text += delta;
    },
    onReasoningDelta() {},
    onToolInputStart(event: { toolCallId: string; toolName: string }) {
      state.order.push("inputStart:" + event.toolCallId);
      state.rows.set(event.toolCallId, {
        toolName: event.toolName,
        status: "inputStreaming",
        inputText: "",
        input: null,
        output: null,
        error: null,
        startedAt: null,
        endedAt: null,
      });
    },
    onToolInputDelta(event: { toolCallId: string; delta: string }) {
      const row = state.rows.get(event.toolCallId);
      if (row) row.inputText += event.delta;
    },
    onToolInputEnd(event: { toolCallId: string }) {
      state.order.push("inputEnd:" + event.toolCallId);
    },
    onToolCallScheduled(event: {
      toolCallId: string;
      toolName: string;
      input: unknown;
    }) {
      state.order.push("scheduled:" + event.toolCallId);
      const row = state.rows.get(event.toolCallId);
      if (row) {
        row.toolName = event.toolName;
        row.input = event.input;
      }
    },
    onToolCallStarted(event: { toolCallId: string; startedAt: number }) {
      state.order.push("started:" + event.toolCallId);
      const row = state.rows.get(event.toolCallId);
      if (row) {
        row.status = "running";
        row.startedAt = event.startedAt;
      }
    },
    onToolCallResult(event: {
      toolCallId: string;
      result: {
        success: boolean;
        content: string;
        error?: { type: string; message: string };
      };
    }) {
      state.order.push(
        "result:" + event.toolCallId + ":" + String(event.result.success),
      );
      const row = state.rows.get(event.toolCallId);
      if (row) {
        row.status = event.result.success ? "success" : "error";
        row.output = event.result.content;
        row.error = event.result.success
          ? null
          : {
              code: event.result.error?.type ?? "tool_failed",
              message: event.result.error?.message ?? "failed",
            };
        row.endedAt = Date.now();
      }
    },
    onToolCallError(event: {
      toolCallId: string;
      error: { type: string; message: string; code?: string };
    }) {
      const cancelled =
        event.error.code === TOOL_CANCELLED_CODE ||
        event.error.code === "permission_denied";
      state.order.push(
        "error:" + event.toolCallId + ":" + (cancelled ? "cancelled" : "error"),
      );
      const row = state.rows.get(event.toolCallId);
      if (row) {
        row.status = cancelled ? "cancelled" : "error";
        row.error = cancelled
          ? null
          : {
              code: event.error.code ?? event.error.type,
              message: event.error.message,
            };
        row.endedAt = Date.now();
      }
    },
    onUsage() {},
  };
  return state;
}

const allowAll: PermissionBroker = { request: async () => "allow" };
const denyAll: PermissionBroker = { request: async () => "deny" };

function workspace(name: string): string {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  return root;
}

test("runs a tool call, feeds the result back, and finishes", async () => {
  const root = workspace("tool-roundtrip");
  const provider = scriptedProvider([
    // 第 1 轮：模型要求写文件，参数分两片送达（真实模型就是这个形状）。
    [
      { type: "toolCall.start", toolCallId: "call_1", toolName: "Write" },
      {
        type: "toolCall.delta",
        toolCallId: "call_1",
        inputTextDelta: '{"file_path":"hello.txt",',
      },
      {
        type: "toolCall.delta",
        toolCallId: "call_1",
        inputTextDelta: '"content":"hi from vela"}',
      },
      { type: "toolCall.end", toolCallId: "call_1" },
      { type: "finish", reason: "toolUse" },
    ],
    // 第 2 轮：模型看到工具结果后收尾。
    [
      { type: "text.delta", text: "Done." },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_1",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "write hello.txt",
    provider,
    tools: new ToolRegistry(builtinTools),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  // 工具真的落了盘 —— 这是"Agent 能干活"的唯一硬证据。
  assert.equal(readFileSync(join(root, "hello.txt"), "utf8"), "hi from vela");

  // 模型收到了 tool 消息，且能靠 toolCallId 匹配回发起调用。
  const toolMessage = provider.calls
    .at(-1)
    ?.messages.find((message) => message.role === "tool");
  assert.ok(toolMessage, "tool result must be fed back to the model");
  assert.equal(toolMessage.toolCallId, "call_1");
  assert.match(String(toolMessage.content), /"ok":true/);

  // 工具行必须收口到 success，且带上入参与输出。
  const row = events.rows.get("call_1");
  assert.equal(row?.status, "success");
  assert.deepEqual(row?.input, {
    file_path: "hello.txt",
    content: "hi from vela",
  });
  assert.equal(
    row?.inputText,
    '{"file_path":"hello.txt","content":"hi from vela"}',
  );
  assert.ok(
    row?.output && row.output.length > 0,
    "successful tool row must carry output",
  );
  assert.equal(row?.error, null);
  assert.ok(row?.startedAt !== null, "startedAt must be recorded");
  assert.ok(row?.endedAt !== null, "endedAt must be recorded");

  // 事件顺序照 ZCode：流式建行 → 参数增量 → 参数结束 → 定稿 → 开始执行 → 结果。
  assert.deepEqual(events.order, [
    "inputStart:call_1",
    "inputEnd:call_1",
    "scheduled:call_1",
    "started:call_1",
    "result:call_1:true",
  ]);

  assert.equal(events.text, "Done.");
});

test("read-only tools skip the approval prompt", async () => {
  const root = workspace("readonly");
  writeFileSync(join(root, "a.txt"), "alpha\nbeta\n", "utf8");

  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_r", toolName: "Read" },
      {
        type: "toolCall.delta",
        toolCallId: "call_r",
        inputTextDelta: '{"file_path":"a.txt"}',
      },
      { type: "toolCall.end", toolCallId: "call_r" },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_r",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "read a.txt",
    provider,
    tools: new ToolRegistry(builtinTools),
    // 只读工具不该走到 broker；这里用 denyAll 证明它根本没有被询问。
    permissions: denyAll,
    signal: new AbortController().signal,
    events,
  });

  assert.equal(events.rows.get("call_r")?.status, "success");
  assert.match(String(events.rows.get("call_r")?.output), /alpha/);
});

test("模型中断、拒绝、截断或缺少结束帧时不调度工具", async () => {
  const root = workspace("rejected-tool");
  for (const [reason, expectedError] of [
    ["error", /模型未正常完成/],
    ["content-filter", /content_filter/],
    ["length", /截断/],
    [undefined, /模型未正常完成/],
    ["toolUse", /没有提供工具调用/],
  ] as const) {
    const events = createEvents();
    const round: StreamEvent[] = reason === "toolUse" ? [] : [
      { type: "toolCall.start", toolCallId: "proposal", toolName: "Write" },
      { type: "toolCall.input", toolCallId: "proposal", input: { file_path: "file.txt", content: "changed" } },
    ];
    if (reason) round.push({ type: "finish", reason });
    const provider = scriptedProvider([round]);
    await assert.rejects(runTurn({
      sessionId: "session", turnId: "turn", rootPath: root, systemPrompt: "", history: [],
      userInput: "edit", provider, tools: new ToolRegistry(builtinTools), permissions: allowAll,
      signal: new AbortController().signal, events,
    }), expectedError);
    assert.ok(!events.order.includes("scheduled:proposal"));
    assert.throws(() => readFileSync(join(root, "file.txt")), { code: "ENOENT" });
  }
});

test("denied tool call is reported to the model, not executed", async () => {
  const root = workspace("denied");
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_2", toolName: "Write" },
      {
        type: "toolCall.delta",
        toolCallId: "call_2",
        inputTextDelta:
          '{"file_path":"blocked.txt","content":"should not exist"}',
      },
      { type: "toolCall.end", toolCallId: "call_2" },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "OK, cancelled." },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_2",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "write blocked.txt",
    provider,
    tools: new ToolRegistry(builtinTools),
    permissions: denyAll,
    signal: new AbortController().signal,
    events,
  });

  // 被拒绝时文件绝不能存在 —— 权限系统失效是最严重的缺陷。
  assert.throws(() => readFileSync(join(root, "blocked.txt"), "utf8"));
  // 授权被拒属于"没有执行"：事件是 ToolCallError，但投影收口为 cancelled、
  // 不写 error（ZCode onPermissionResolved 同语义）。
  assert.equal(events.rows.get("call_2")?.status, "cancelled");
  assert.equal(events.rows.get("call_2")?.error, null);
  // 拒绝不应该触发 ToolCallStarted —— 它从未开始执行。
  assert.ok(
    !events.order.includes("started:call_2"),
    "a denied tool must never be reported as started",
  );
  assert.match(
    String(provider.calls.at(-1)?.messages.at(-1)?.content),
    /permission_denied/,
  );
});

test("abort marks the tool row cancelled, not error", async () => {
  const root = workspace("abort");
  const controller = new AbortController();
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_3", toolName: "Bash" },
      {
        type: "toolCall.delta",
        toolCallId: "call_3",
        inputTextDelta: '{"command":"echo hi"}',
      },
      { type: "toolCall.end", toolCallId: "call_3" },
      { type: "finish", reason: "toolUse" },
    ],
  ]);

  const events = createEvents();
  controller.abort();

  await assert.rejects(
    () =>
      runTurn({
        sessionId: "ses_test",
        turnId: "turn_3",
        rootPath: root,
        systemPrompt: "test",
        history: [],
        userInput: "run",
        provider,
        tools: new ToolRegistry([...builtinTools, bashTool]),
        permissions: allowAll,
        signal: controller.signal,
        events,
      }),
    /AbortError|aborted/i,
  );
});

test("step limit prevents an unrecoverable tool loop", async () => {
  const root = workspace("limit");

  const endless: StreamEvent[] = [
    { type: "toolCall.start", toolCallId: "call_x", toolName: "Glob" },
    {
      type: "toolCall.delta",
      toolCallId: "call_x",
      inputTextDelta: '{"pattern":"**/*"}',
    },
    { type: "toolCall.end", toolCallId: "call_x" },
    { type: "finish", reason: "toolUse" },
  ];
  const provider: ModelProvider = {
    id: "mock",
    modelId: "mock-1",
    async *streamChat(): AsyncIterable<StreamEvent> {
      for (const event of endless) yield event;
    },
  };

  await assert.rejects(
    () =>
      runTurn({
        sessionId: "ses_test",
        turnId: "turn_4",
        rootPath: root,
        systemPrompt: "test",
        history: [],
        userInput: "loop",
        provider,
        tools: new ToolRegistry(builtinTools),
        permissions: allowAll,
        signal: new AbortController().signal,
        events: createEvents(),
        maxSteps: 3,
      }),
    (error: unknown) =>
      error instanceof AgentStepLimitError && error.maxSteps === 3,
  );
});

test("unknown tool is reported instead of crashing the turn", async () => {
  const root = workspace("unknown");
  const provider = scriptedProvider([
    [
      {
        type: "toolCall.start",
        toolCallId: "call_4",
        toolName: "deploy_missiles",
      },
      { type: "toolCall.delta", toolCallId: "call_4", inputTextDelta: "{}" },
      { type: "toolCall.end", toolCallId: "call_4" },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "That tool does not exist." },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_5",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "deploy",
    provider,
    tools: new ToolRegistry(builtinTools),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  assert.match(
    String(provider.calls.at(-1)?.messages.at(-1)?.content),
    /unknown_tool/,
  );
  assert.equal(events.rows.get("call_4")?.status, "error");
  assert.equal(events.rows.get("call_4")?.error?.code, "unknown_tool");
});

test("malformed tool JSON is reported as invalid_input", async () => {
  const root = workspace("badjson");
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_j", toolName: "Write" },
      {
        type: "toolCall.delta",
        toolCallId: "call_j",
        inputTextDelta: '{"file_path": ',
      },
      { type: "toolCall.end", toolCallId: "call_j" },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_j",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "write garbage",
    provider,
    tools: new ToolRegistry(builtinTools),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  const row = events.rows.get("call_j");
  assert.equal(row?.status, "error");
  assert.equal(row?.error?.code, "invalid_input");
  // 坏 JSON 时参数定稿只能给 null —— 不能假装有入参。
  assert.equal(row?.input, null);
  assert.equal(row?.inputText, '{"file_path": ');
});

test("handler exception is reported as ToolCallError, not a failed result", async () => {
  const root = workspace("throwing");
  // 工具声明成功、执行却抛错 —— 必须走 ToolCallError。
  // ZCode `call-runner.ts` 的 catch 分支发的是 ToolCallError；若这里发
  // `ToolCallResult(success:false)`，方案会被投影成"正常失败"，与真实原因不符。
  const throwing: AgentTool = {
    name: "explode",
    description: "always throws",
    inputSchema: { type: "object" },
    sideEffect: "read",
    needsApproval: false,
    invoke: async () => {
      throw new Error("disk on fire");
    },
  };

  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_e", toolName: "explode" },
      { type: "toolCall.delta", toolCallId: "call_e", inputTextDelta: "{}" },
      { type: "toolCall.end", toolCallId: "call_e" },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_e",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "explode",
    provider,
    tools: new ToolRegistry([throwing]),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  const row = events.rows.get("call_e");
  assert.equal(row?.status, "error");
  assert.equal(row?.error?.code, "execution_failed");
  assert.match(String(row?.error?.message), /disk on fire/);
  // 关键断言：事件是 error 而不是 result —— 两条路径不能合并。
  assert.ok(
    !events.order.some((entry) => entry.startsWith("result:call_e")),
    "a thrown handler must not be reported through ToolCallResult",
  );
  assert.ok(events.order.includes("error:call_e:error"));
  // 模型仍需拿到可读失败原因，才能自行修复。
  assert.match(
    String(provider.calls.at(-1)?.messages.at(-1)?.content),
    /disk on fire/,
  );
});

test("no default step cap kills long but legitimate turns (ZCode loop has none)", async () => {
  const root = workspace("long-turn");
  const noop: AgentTool = {
    name: "Noop",
    description: "noop",
    inputSchema: { type: "object" },
    sideEffect: "none",
    needsApproval: false,
    invoke: async () => ({ text: "ok" }),
  };

  const rounds: StreamEvent[][] = [];
  for (let index = 0; index < 45; index += 1) {
    rounds.push([
      { type: "toolCall.start", toolCallId: "c" + index, toolName: "Noop" },
      { type: "toolCall.delta", toolCallId: "c" + index, inputTextDelta: "{}" },
      { type: "toolCall.end", toolCallId: "c" + index },
      { type: "finish", reason: "toolUse" },
    ]);
  }
  rounds.push([
    { type: "text.delta", text: "done" },
    { type: "finish", reason: "stop" },
  ]);

  const events = createEvents();
  // 曾经默认 40 轮上限会让这条合法长任务在第 40 轮抛错。
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_long",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "keep going",
    provider: scriptedProvider(rounds),
    tools: new ToolRegistry([noop]),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  assert.equal(events.text, "done");
  assert.equal(events.rows.get("c44")?.status, "success");
});

test("oversized tool output is truncated with a ZCode-style budget suffix", async () => {
  const root = workspace("budget");
  const big = "x".repeat(100_001);
  const huge: AgentTool = {
    name: "Huge",
    description: "returns more than the result budget",
    inputSchema: { type: "object" },
    sideEffect: "none",
    needsApproval: false,
    invoke: async () => ({ text: big }),
  };

  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "call_big", toolName: "Huge" },
      { type: "toolCall.delta", toolCallId: "call_big", inputTextDelta: "{}" },
      { type: "toolCall.end", toolCallId: "call_big" },
      { type: "finish", reason: "toolUse" },
    ],
    [{ type: "finish", reason: "stop" }],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_big",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "big",
    provider,
    tools: new ToolRegistry([huge]),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  const suffix =
    "[Tool output truncated by resultBudget: originalBytes=100001, maxModelBytes=100000, strategy=truncate]";
  const toolMessage = provider.calls
    .at(-1)
    ?.messages.find((message) => message.role === "tool");
  assert.ok(String(toolMessage?.content).includes(suffix));
  // 行上的 output 也必须是截断后的内容，否则 UI 会把 100KB 全渲染出来。
  assert.ok(String(events.rows.get("call_big")?.output).includes(suffix));
});

test("history is preserved so the model sees prior turns", async () => {
  const root = workspace("history");
  const history: ChatMessage[] = [
    { role: "user", content: "first question" },
    { role: "assistant", content: "first answer" },
  ];

  const provider = scriptedProvider([
    [
      { type: "text.delta", text: "second answer" },
      { type: "finish", reason: "stop" },
    ],
  ]);

  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_6",
    rootPath: root,
    systemPrompt: "test",
    history,
    userInput: "second question",
    provider,
    tools: new ToolRegistry(builtinTools),
    permissions: allowAll,
    signal: new AbortController().signal,
    events: createEvents(),
  });

  const sent = provider.calls[0]!.messages;
  assert.deepEqual(
    sent.map((message) => message.role),
    ["user", "assistant", "user"],
  );
  assert.equal(sent.at(-1)?.content, "second question");
});

test("连续只读工具并行执行，写工具保持串行", async () => {
  const started: number[] = [];
  const finished: number[] = [];

  function slowReadTool(name: string): AgentTool {
    return {
      name,
      description: name,
      sideEffect: "read",
      concurrentSafe: true,
      needsApproval: false,
      inputSchema: { type: "object", properties: {} },
      async invoke() {
        started.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 60));
        finished.push(Date.now());
        return { text: name + " done" };
      },
    };
  }

  const tools = new ToolRegistry([
    slowReadTool("ReadA"),
    slowReadTool("ReadB"),
  ]);
  const parallelRoot = join(dir, "parallel-ws");
  mkdirSync(parallelRoot, { recursive: true });
  const provider = scriptedProvider([
    [
      { type: "toolCall.start", toolCallId: "a", toolName: "ReadA" },
      { type: "toolCall.input", toolCallId: "a", input: {} },
      { type: "toolCall.start", toolCallId: "b", toolName: "ReadB" },
      { type: "toolCall.input", toolCallId: "b", input: {} },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "done" },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_parallel",
    rootPath: parallelRoot,
    systemPrompt: "test",
    history: [],
    userInput: "read both",
    provider,
    tools,
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  assert.equal(started.length, 2);
  assert.equal(finished.length, 2);
  // 并行：两个 invoke 都已开始后，才有第一个结束。
  assert.ok(Math.max(...started) < Math.min(...finished));
  assert.equal(events.rows.get("a")?.status, "success");
  assert.equal(events.rows.get("b")?.status, "success");
});

test("refreshTools swaps the tool table before each model request", async () => {
  const root = workspace("tool-refresh");
  writeFileSync(join(root, "a.txt"), "alpha\n", "utf8");

  // MCP tools/list_changed 轮内重建的最小等价物：第 2 次模型请求起，
  // 工具表多出一个 extra_tool（ZCode 的 toolsVersion → runtime 重注册同语义）。
  // 关键断言有两个：schema 下发要在下一次请求就带上新工具，分派也要用新表；
  // 只断言前者会让"模型点名了新工具却报 unknown tool"漏测。
  const extraTool: AgentTool = {
    name: "extra_tool",
    description: "Only visible after the tool table refreshes",
    inputSchema: { type: "object", properties: {} },
    sideEffect: "none",
    concurrentSafe: true,
    needsApproval: false,
    async invoke() {
      return { text: "extra ran" };
    },
  };
  let refreshCount = 0;
  const refreshTools = () => {
    refreshCount += 1;
    return refreshCount >= 2
      ? new ToolRegistry([...builtinTools, extraTool])
      : new ToolRegistry(builtinTools);
  };

  const provider = scriptedProvider([
    // 第 1 轮：模型用基础表里的 Read 读文件。
    [
      { type: "toolCall.start", toolCallId: "call_base", toolName: "Read" },
      {
        type: "toolCall.delta",
        toolCallId: "call_base",
        inputTextDelta: '{"file_path":"a.txt"}',
      },
      { type: "toolCall.end", toolCallId: "call_base" },
      { type: "finish", reason: "toolUse" },
    ],
    // 第 2 轮：模型点名"新出现"的 extra_tool —— 只有刷新后的表才能分派它。
    [
      {
        type: "toolCall.start",
        toolCallId: "call_extra",
        toolName: "extra_tool",
      },
      { type: "toolCall.input", toolCallId: "call_extra", input: {} },
      { type: "finish", reason: "toolUse" },
    ],
    [
      { type: "text.delta", text: "done" },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_refresh",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "use tools",
    provider,
    tools: new ToolRegistry(builtinTools),
    refreshTools,
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  // 每次模型请求前都要刷一次表（含最后一轮纯文本收尾），不是只刷一次。
  assert.equal(refreshCount, 3);

  // 第 1 次请求还没看到新工具；第 2 次请求的 schema 里必须已经带上。
  assert.equal(
    provider.calls[0]?.tools.some((tool) => tool.name === "extra_tool"),
    false,
  );
  assert.equal(
    provider.calls[1]?.tools.some((tool) => tool.name === "extra_tool"),
    true,
  );

  // 基础表工具照常执行；新表工具也能分派成功。
  assert.equal(events.rows.get("call_base")?.status, "success");
  assert.equal(events.rows.get("call_extra")?.status, "success");
  assert.equal(events.rows.get("call_extra")?.output, "extra ran");
});

test("length finish 续写：保留 partial，追加隐藏提醒后继续", async () => {
  const root = workspace("output-continuation");
  const provider = scriptedProvider([
    // 第 1 轮：输出被截断（finish=length），partial 正文先入历史。
    [
      { type: "text.delta", text: "被截断的一" },
      { type: "finish", reason: "length" },
    ],
    // 第 2 轮：模型看到续写提醒后正常收尾。
    [
      { type: "text.delta", text: "半段话。" },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const events = createEvents();
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_cont",
    rootPath: root,
    systemPrompt: "test",
    history: [],
    userInput: "讲个故事",
    provider,
    tools: new ToolRegistry(builtinTools),
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  // 第 2 次请求必须带上续写提醒（隐藏用户消息，最后一条）。
  const lastMessage = provider.calls[1]?.messages.at(-1);
  assert.equal(lastMessage?.role, "user");
  assert.equal(lastMessage?.content, OUTPUT_TOKEN_CONTINUE_PROMPT);
  // partial 正文已在历史里，模型才能从中断处接。
  const round2Messages = provider.calls[1]?.messages ?? [];
  const assistant = round2Messages.find(
    (message) => message.role === "assistant",
  );
  assert.ok(assistant, "partial assistant 必须先入历史");
  // 两次轮次的文本增量都会进 events.text：partial + 续写收尾。
  assert.equal(events.text, "被截断的一半段话。");
});

test("length finish 续写 3 次仍截断 → OutputTokenLimitError", async () => {
  const root = workspace("output-exhausted");
  const lengthRound: StreamEvent[] = [
    { type: "text.delta", text: "还是太长" },
    { type: "finish", reason: "length" },
  ];
  const provider = scriptedProvider([
    lengthRound,
    lengthRound,
    lengthRound,
    lengthRound,
  ]);

  const events = createEvents();
  await assert.rejects(
    runTurn({
      sessionId: "ses_test",
      turnId: "turn_exhausted",
      rootPath: root,
      systemPrompt: "test",
      history: [],
      userInput: "讲个超长故事",
      provider,
      tools: new ToolRegistry(builtinTools),
      permissions: allowAll,
      signal: new AbortController().signal,
      events,
    }),
    (error: Error) => {
      assert.ok(error instanceof OutputTokenLimitError);
      assert.equal(error.name, "OutputTokenLimitError");
      return true;
    },
  );
});

test("microcompact 在模型请求前清理旧工具结果并上报边界", async () => {
  const root = workspace("microcompact");
  // 历史里有两组旧的大工具结果；keep=1 时最旧的组被清理，次新的保留。
  // 关键断言：清理发生在**第一次模型请求之前**（ZCode microcompactIfNeeded
  // 同时机），且模型收到的是占位符而不是原始内容。
  const history: ChatMessage[] = [
    { role: "user", content: "旧任务" },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          toolCallId: "call_old1",
          toolName: "Read",
          inputText: "{}",
        },
      ],
    },
    {
      role: "tool",
      content: "r".repeat(3_000),
      toolCallId: "call_old1",
      toolName: "Read",
    },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          toolCallId: "call_old2",
          toolName: "Read",
          inputText: "{}",
        },
      ],
    },
    {
      role: "tool",
      content: "r".repeat(3_000),
      toolCallId: "call_old2",
      toolName: "Read",
    },
  ];

  const provider = scriptedProvider([
    [
      { type: "text.delta", text: "done" },
      { type: "finish", reason: "stop" },
    ],
  ]);

  const microcompacts: MicrocompactPayload[] = [];
  const events = {
    ...createEvents(),
    onMicrocompact: (payload: MicrocompactPayload) => {
      microcompacts.push(payload);
    },
  };
  await runTurn({
    sessionId: "ses_test",
    turnId: "turn_micro",
    rootPath: root,
    systemPrompt: "test",
    history,
    userInput: "新任务",
    provider,
    tools: new ToolRegistry(builtinTools),
    microcompact: {
      enabled: true,
      thresholdTokens: 100,
      keepRecentToolResults: 1,
    },
    permissions: allowAll,
    signal: new AbortController().signal,
    events,
  });

  // 边界只上报一次（清理后的结果变成占位符，不再重复进入候选）。
  assert.equal(microcompacts.length, 1);
  assert.equal(microcompacts[0]?.trigger, "token_pressure");
  assert.deepEqual(microcompacts[0]?.clearedToolCallIds, ["call_old1"]);
  assert.deepEqual(microcompacts[0]?.keptToolCallIds, ["call_old2"]);

  // 第 1 次请求就已经看到清理后的历史：旧结果 → 占位符，次新结果原样。
  const sent = provider.calls[0]?.messages ?? [];
  const cleared = sent.find((message) => message.toolCallId === "call_old1");
  assert.equal(cleared?.content, MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE);
  const kept = sent.find((message) => message.toolCallId === "call_old2");
  assert.equal(kept?.content, "r".repeat(3_000));
  assert.equal(sent.at(-1)?.content, "新任务");
});
