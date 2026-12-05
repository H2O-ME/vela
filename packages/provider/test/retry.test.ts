import assert from "node:assert/strict";
import { test } from "node:test";
import type { StreamChatParams, StreamEvent } from "@vela/agent-core";
import {
  classifyModelFailure,
  calculateRetryDelay,
  resolveRetryOptions,
  retryWaitJitterSpreadMs,
  sleep,
  ModelErrorCode,
  ModelFailureReason,
  ModelRetryReason,
} from "../src/retry.js";
import { createRetryableStream } from "../src/stream-retry.js";
import { createModelProvider } from "../src/providers.js";

/**
 * 模型请求重试与失败分类的单元测试。
 *
 * ZCode 的对应行为都写在 adapters/src/model 的注释里，这里把关键契约固化：
 * 分类链的顺序（abort → 超窗 → 超时 → 429/529/401/403/404/400/5xx → 网络）、
 * 退避曲线（Retry-After 优先 + 正向抖动）、前奏缓冲（提交前可整段重试）、
 * 空补全重试（一次，且非确定性终止原因才重试）。
 */

const defaultRetry = resolveRetryOptions(undefined, {});
const quickRetry = resolveRetryOptions(
  { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, jitter: false },
  {},
);

test("OpenAI 兼容响应保留原始结束原因，用于空响应重试、拒绝和超窗诊断", async (t) => {
  const finishes = ["unrecognized", "stop", "sensitive", "model_context_window_exceeded"];
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    const reason = finishes[calls.length];
    assert.ok(reason);
    calls.push(reason);
    const chunk = { id: "fixture", model: "test", choices: [
      { index: 0, delta: reason === "stop" ? { content: "recovered" } : {}, finish_reason: reason },
    ] };
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const options = { providerId: "test", modelId: "test", kind: "openai-compatible", apiKey: "fixture",
    baseUrl: "https://test.invalid/v1", retry: quickRetry };
  const provider = createModelProvider(options);
  const run = () => collect(provider.streamChat({ messages: [{ role: "user", content: "test" }],
    systemPrompt: "", tools: [], signal: new AbortController().signal }));
  assert.ok((await run()).some(event => event.type === "text.delta" && event.text === "recovered"));
  assert.deepEqual(calls, finishes.slice(0, 2));
  assert.deepEqual((await run()).at(-1), { type: "finish", reason: "content-filter" });
  await assert.rejects(run(), /context_window_exceeded/);
  assert.deepEqual(calls, finishes);
  assert.throws(() => createModelProvider({ ...options, kind: "anthropic", apiKey: null }), /API Key/);
});

test("兼容网关透传的标准文本结束原因可正常收尾，未知标记不能确认工具调用", async (t) => {
  const provider = createModelProvider({ providerId: "gateway", kind: "openai-compatible", modelId: "fixture",
    apiKey: "fixture", baseUrl: "https://test.invalid/v1", retry: quickRetry });
  let finish = "end_turn";
  let withTool = false;
  t.mock.method(globalThis, "fetch", async () => {
    const delta = withTool
      ? { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Example", arguments: "{}" } }] }
      : { content: "文本" };
    const chunk = { choices: [{ index: 0, delta, finish_reason: finish }] };
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  const params = finishFixtureParams();
  for (const [raw, expected] of [
    ["end_turn", "stop"], ["stop_sequence", "stop"], ["max_tokens", "length"], ["unknown", "error"],
  ] as const) {
    finish = raw;
    assert.deepEqual((await collect(provider.streamChat(params))).at(-1), { type: "finish", reason: expected }, raw);
  }
  withTool = true;
  for (const [raw, expected] of [["tool_calls", "toolUse"], ["end_turn", "error"], ["unknown", "error"]] as const) {
    finish = raw;
    const events = await collect(provider.streamChat(params));
    assert.ok(events.some(event => event.type === "toolCall.input"));
    assert.deepEqual(events.at(-1), { type: "finish", reason: expected }, raw);
  }
});

test("Anthropic 已完成的文本和工具遵循原生结束标志，未收全参数的工具不能使用", async (t) => {
  const provider = createModelProvider({ providerId: "anthropic", kind: "anthropic", modelId: "claude-sonnet-4",
    apiKey: "fixture", baseUrl: "https://test.invalid/v1", retry: quickRetry });
  let finish = "end_turn";
  let partialTool = false;
  t.mock.method(globalThis, "fetch", async () => {
    const tool = finish === "tool_use";
    const events = [
      { type: "message_start", message: { id: "fixture", role: "assistant", model: "claude-sonnet-4", usage: { input_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: tool ? { type: "tool_use", id: "call_1", name: "Example", input: {} } : { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: tool ? { type: "input_json_delta", partial_json: partialTool ? '{"part":' : "{}" } : { type: "text_delta", text: "文本" } },
      ...(!partialTool ? [{ type: "content_block_stop", index: 0 }] : []),
      { type: "message_delta", delta: { stop_reason: finish }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ];
    return new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const params = finishFixtureParams();
  for (const [raw, expected] of [
    ["end_turn", "stop"], ["stop_sequence", "stop"], ["max_tokens", "length"],
    ["refusal", "content-filter"], ["tool_use", "toolUse"], ["unrecognized", "error"],
  ] as const) {
    finish = raw;
    const events = await collect(provider.streamChat(params));
    assert.deepEqual(events.at(-1), { type: "finish", reason: expected }, raw);
    if (raw === "tool_use") assert.ok(events.some(event => event.type === "toolCall.input"));
  }
  partialTool = true;
  finish = "tool_use";
  await assert.rejects(collect(provider.streamChat(params)), /工具/);
});

function finishFixtureParams(): StreamChatParams {
  return {
    messages: [{ role: "user", content: "test" }], systemPrompt: "", signal: new AbortController().signal,
    tools: [{ name: "Example", description: "用于核对工具参数", inputSchema: { type: "object", properties: {} } }],
  };
}

async function collect(
  stream: AsyncIterable<StreamEvent>,
): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

// ---------------------------------------------------------------------------
// 分类器
// ---------------------------------------------------------------------------

test("classify: abort → cancelled 且不可重试", () => {
  const controller = new AbortController();
  controller.abort();
  const failure = classifyModelFailure(new Error("boom"), controller.signal);
  assert.equal(failure.code, ModelErrorCode.ModelRequestCancelled);
  assert.equal(failure.reason, ModelFailureReason.Cancelled);
  assert.equal(failure.retryable, false);
});

test("classify: 429 → rate_limited 可重试；401 → 鉴权不可重试", () => {
  const rateLimited = classifyModelFailure(
    Object.assign(new Error("slow down"), { statusCode: 429 }),
  );
  assert.equal(rateLimited.code, ModelErrorCode.ModelRateLimited);
  assert.equal(rateLimited.reason, ModelFailureReason.RateLimited);
  assert.equal(rateLimited.retryable, true);

  const auth = classifyModelFailure(
    Object.assign(new Error("no key"), { statusCode: 401 }),
  );
  assert.equal(auth.code, ModelErrorCode.ProviderNotConfigured);
  assert.equal(auth.reason, ModelFailureReason.AuthFailed);
  assert.equal(auth.retryable, false);
});

test("classify: 400 带超窗文案 → context_exceeded；普通 400 → invalid_request", () => {
  const exceeded = classifyModelFailure(
    Object.assign(
      new Error("prompt is too long: 200000 tokens > 128000 maximum"),
      {
        statusCode: 400,
      },
    ),
  );
  assert.equal(exceeded.code, ModelErrorCode.ModelContextExceeded);
  assert.equal(exceeded.reason, ModelFailureReason.ContextExceeded);
  assert.equal(exceeded.retryable, false);

  const invalid = classifyModelFailure(
    Object.assign(new Error("missing field"), { statusCode: 400 }),
  );
  assert.equal(invalid.code, ModelErrorCode.InvalidModelRequest);
  assert.equal(invalid.reason, ModelFailureReason.InvalidRequest);
});

test("classify: 5xx → server_error 可重试；网络码 → network_error 可重试", () => {
  const server = classifyModelFailure(
    Object.assign(new Error("bad gateway"), { statusCode: 502 }),
  );
  assert.equal(server.reason, ModelFailureReason.ServerError);
  assert.equal(server.retryable, true);

  const network = classifyModelFailure(
    Object.assign(new Error("reset"), { code: "ECONNRESET" }),
  );
  assert.equal(network.reason, ModelFailureReason.NetworkError);
  assert.equal(network.retryReason, ModelRetryReason.NetworkError);
  assert.equal(network.retryable, true);
});

test("classify: 未知失败不可重试", () => {
  const failure = classifyModelFailure(new Error("mystery"));
  assert.equal(failure.code, ModelErrorCode.ModelRequestFailed);
  assert.equal(failure.reason, ModelFailureReason.Unknown);
  assert.equal(failure.retryable, false);
});

// ---------------------------------------------------------------------------
// 退避与预算
// ---------------------------------------------------------------------------

test("resolve: 默认档与 ZCode 相同（10 次重试 + 首次 = 11 次尝试）", () => {
  assert.deepEqual(defaultRetry, {
    maxAttempts: 11,
    baseDelayMs: 2000,
    backoffFactor: 2,
    maxDelayMs: 60000,
    jitter: true,
  });
});

test("resolve: VELA_MODEL_RETRY_* 环境变量覆盖默认档", () => {
  const resolved = resolveRetryOptions(undefined, {
    VELA_MODEL_RETRY_MAX_RETRIES: "2",
    VELA_MODEL_RETRY_BASE_DELAY_MS: "500",
    VELA_MODEL_RETRY_BACKOFF_FACTOR: "3",
    VELA_MODEL_RETRY_MAX_DELAY_MS: "4000",
  });
  assert.deepEqual(resolved, {
    maxAttempts: 3,
    baseDelayMs: 500,
    backoffFactor: 3,
    maxDelayMs: 4000,
    jitter: true,
  });
});

test("delay: 指数退避封顶；Retry-After 合理时优先且抖动只往后加", () => {
  assert.equal(calculateRetryDelay(quickRetry, 1), 0);
  const noJitter = { ...defaultRetry, jitter: false };
  assert.equal(calculateRetryDelay(noJitter, 1), 2000);
  assert.equal(calculateRetryDelay(noJitter, 2), 4000);
  assert.equal(calculateRetryDelay(noJitter, 20), 60000);

  // 360s 超过 5 分钟上限且不小于指数退避 → 不采纳，退回本地退避；
  // 30s 合理 → 采纳并加正向抖动（等待 ≥ Retry-After）。
  const tooLong = calculateRetryDelay(noJitter, 1, 360_000);
  assert.equal(tooLong, 2000);
  const reasonable = calculateRetryDelay(defaultRetry, 1, 30_000);
  assert.ok(reasonable >= 30_000);
  assert.ok(reasonable <= 30_000 + retryWaitJitterSpreadMs(30_000));
});

test("sleep: 0ms 直接返回；aborted 立即拒绝", async () => {
  await assert.doesNotReject(sleep(0));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(sleep(0, controller.signal));
});

// ---------------------------------------------------------------------------
// attempt 循环（前奏缓冲 / 空补全 / 提交后不重试）
// ---------------------------------------------------------------------------

interface AttemptScript {
  events?: StreamEvent[];
  error?: Error;
}

/** 每次调用依次执行一段剧本；剧本用完后的所有调用都产出 ok。 */
function scriptedAttempts(
  scripts: AttemptScript[],
  ok: StreamEvent[],
): () => AsyncIterable<StreamEvent> {
  let call = 0;
  return () => {
    call += 1;
    const script = scripts[call - 1];
    return (async function* () {
      if (script) {
        yield* script.events ?? [];
        throw script.error ?? new Error("scripted failure");
      }
      yield* ok;
    })();
  };
}

function statusError(statusCode: number): Error {
  return Object.assign(new Error(`http ${statusCode}`), { statusCode });
}

function networkError(): Error {
  return Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
}

test("stream retry: 提交前失败整段重试，前奏不泄漏", async () => {
  const produce = scriptedAttempts(
    [
      {
        events: [{ type: "toolCall.start", toolCallId: "a", toolName: "Read" }],
        error: statusError(502),
      },
    ],
    [
      { type: "toolCall.start", toolCallId: "b", toolName: "Read" },
      { type: "toolCall.input", toolCallId: "b", input: {} },
      { type: "finish", reason: "toolUse" },
    ],
  );

  const out = await collect(
    createRetryableStream(produce, { retry: quickRetry }),
  );
  assert.deepEqual(
    out.map((event) => event.type),
    ["toolCall.start", "toolCall.input", "finish"],
  );
  // 第一次尝试的 toolCallId "a" 不得出现。
  assert.ok(
    out.every((event) => !("toolCallId" in event) || event.toolCallId !== "a"),
  );
});

test("stream retry: 提交后失败不重试，错误带分类结果", async () => {
  let calls = 0;
  const produce = () => {
    calls += 1;
    return (async function* (): AsyncIterable<StreamEvent> {
      yield { type: "text.delta", text: "partial" };
      yield { type: "text.delta", text: " answer" };
      throw statusError(502);
    })();
  };

  await assert.rejects(
    collect(createRetryableStream(produce, { retry: quickRetry })),
    (
      error: Error & { failure?: { statusCode?: number; retryable?: boolean } },
    ) => {
      assert.equal(error.name, "ModelRequestError");
      assert.equal(error.failure?.statusCode, 502);
      assert.equal(error.failure?.retryable, true);
      return true;
    },
  );
  assert.equal(calls, 1, "已提交增量后禁止重试");
});

test("stream retry: 非重试失败（401）首次即抛", async () => {
  let calls = 0;
  const produce = () => {
    calls += 1;
    return (async function* (): AsyncIterable<StreamEvent> {
      throw statusError(401);
    })();
  };

  await assert.rejects(
    collect(createRetryableStream(produce, { retry: quickRetry })),
  );
  assert.equal(calls, 1);
});

test("stream retry: 重试预算用尽后抛出最后一次的分类错误", async () => {
  const produce = scriptedAttempts(
    Array.from({ length: 3 }, () => ({ error: networkError() })),
    [{ type: "finish", reason: "stop" }],
  );

  await assert.rejects(
    collect(createRetryableStream(produce, { retry: quickRetry })),
    (error: Error & { failure?: { reason?: string } }) => {
      assert.equal(error.failure?.reason, ModelFailureReason.NetworkError);
      return true;
    },
  );
});

test("stream retry: 零输出补全（非 stop / 非确定原因）重试一次", async () => {
  let calls = 0;
  const produce = () => {
    calls += 1;
    if (calls === 1) {
      return (async function* (): AsyncIterable<StreamEvent> {
        yield { type: "finish", reason: "error" };
      })();
    }
    return (async function* (): AsyncIterable<StreamEvent> {
      yield { type: "text.delta", text: "recovered" };
      yield { type: "finish", reason: "stop" };
    })();
  };

  const out = await collect(
    createRetryableStream(produce, { retry: quickRetry }),
  );
  assert.equal(calls, 2);
  assert.deepEqual(
    out.map((event) => event.type),
    ["text.delta", "finish"],
  );
});

test("stream retry: 零输出但终止原因是 content-filter / stop 时按 ZCode 不重试", async () => {
  for (const reason of ["content-filter", "stop"] as const) {
    let calls = 0;
    const produce = () => {
      calls += 1;
      return (async function* (): AsyncIterable<StreamEvent> {
        yield { type: "finish", reason };
      })();
    };
    const out = await collect(
      createRetryableStream(produce, { retry: quickRetry }),
    );
    assert.equal(calls, 1, `reason=${reason} 不应重试`);
    assert.deepEqual(out, [{ type: "finish", reason }]);
  }
});

test("stream retry: 有 usage 的空文本不算零输出", async () => {
  let calls = 0;
  const produce = () => {
    calls += 1;
    return (async function* (): AsyncIterable<StreamEvent> {
      yield { type: "usage", inputTokens: 10, outputTokens: 0 };
      yield { type: "finish", reason: "error" };
    })();
  };
  const out = await collect(
    createRetryableStream(produce, { retry: quickRetry }),
  );
  assert.equal(calls, 1);
  assert.deepEqual(out, [
    { type: "usage", inputTokens: 10, outputTokens: 0 },
    { type: "finish", reason: "error" },
  ]);
});

test("stream retry: 只有增量没有定稿的工具流不算零输出，前奏在 EOF 放行", async () => {
  let calls = 0;
  const produce = () => {
    calls += 1;
    return (async function* (): AsyncIterable<StreamEvent> {
      yield { type: "toolCall.start", toolCallId: "t", toolName: "Read" };
      yield {
        type: "toolCall.delta",
        toolCallId: "t",
        inputTextDelta: '{"file_path":"a"}',
      };
      yield { type: "toolCall.end", toolCallId: "t" };
      yield { type: "finish", reason: "error" };
    })();
  };
  const out = await collect(
    createRetryableStream(produce, { retry: quickRetry }),
  );
  assert.equal(calls, 1, "已 started 的工具调用进空补全判定，不重试");
  assert.deepEqual(
    out.map((event) => event.type),
    ["toolCall.start", "toolCall.delta", "toolCall.end", "finish"],
  );
});
