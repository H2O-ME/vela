import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ChannelClient,
  ProxyChannel,
  RpcPeer,
  createLoopbackPair,
} from "@vela/rpc";
import { IAgentService, IProjectService, IProviderService, ISessionService } from "@vela/services";
import { createHost } from "@vela/services/node";
import type { ApprovalInboxSnapshot, ConversationSnapshot, PendingInteraction } from "@vela/shared";

function streamed(body: string): Response {
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

test("history opens when credential material is missing or damaged; recovery and restored keys coexist", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "vela-credential-recovery-"));
  const secret = join(root, "secret.key");
  const start = () => createHost(createLoopbackPair()[1], {
    userDataDir: root, homeDirectory: root, platform: "test", version: "test",
  });
  let host = await start();
  t.after(async () => {
    await host.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    requests.push(new Headers(init.headers).get("authorization") ?? "");
    return streamed('data: {"id":"reply","model":"test","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const cloud = { name: "Example", kind: "openai-compatible" as const, baseUrl: "https://test.invalid/v1", modelId: "test" };
  // 凭据替身在运行时生成：源码里不写可用字面量，扫描器也就不会把它当作泄露的密钥。
  // 每次运行换值同时能验证「旧 Key 被新 Key 覆盖」看的是内容而不是固定字符串。
  const firstKey = `fixture-first-${randomUUID()}`;
  const secondKey = `fixture-second-${randomUUID()}`;
  const recoveredKey = `fixture-recovered-${randomUUID()}`;
  const first = await host.services.providerService.connectCloudModel({ ...cloud, apiKey: firstKey });
  const second = await host.services.providerService.connectCloudModel({ ...cloud, apiKey: secondKey });
  assert.ok(first.ok && second.ok);
  const project = await host.services.projectService.add({ rootPath: root });
  const session = await host.services.sessionService.create({
    projectId: project.id, model: { providerId: first.provider.id, modelId: cloud.modelId },
  });
  await host.services.agentService.send({ sessionId: session.id, text: "message before recovery" });
  await waitFor(async () => (await host.services.sessionService.list({ projectId: project.id }))[0]?.phase === "completedSuccess", "turn did not finish");
  const rows = await host.services.sessionService.rows({ sessionId: session.id });
  assert.ok(rows.some(row => row.kind === "userInput" && row.text === "message before recovery"));
  await host.dispose();
  const original = readFileSync(secret);
  unlinkSync(secret);

  for (const material of [undefined, Buffer.from("truncated"), Buffer.alloc(32, 7)]) {
    if (material) writeFileSync(secret, material);
    host = await start();
    assert.deepEqual(await host.services.sessionService.rows({ sessionId: session.id }), rows);
    const unavailable = (await host.services.providerService.list()).find(p => p.id === first.provider.id);
    assert.ok(unavailable?.apiKeyUnavailable && !unavailable.hasApiKey);
    assert.equal(existsSync(secret), material !== undefined);
    if (material) assert.deepEqual(readFileSync(secret), material);
    const before = requests.length;
    assert.deepEqual(await host.services.providerService.connectCloudModel({ ...cloud, providerId: first.provider.id }),
      { ok: false, reason: "unreadable-key" });
    await assert.rejects(host.services.agentService.send({ sessionId: session.id, text: "blocked" }), /credential-unavailable/);
    await assert.rejects(host.services.providerService.upsert({
      id: first.provider.id, name: cloud.name, kind: cloud.kind, baseUrl: "https://different.invalid",
    }), /API Key/);
    assert.equal(requests.length, before);
    await host.dispose();
  }

  host = await start();
  assert.ok((await host.services.providerService.connectCloudModel({
    ...cloud, providerId: first.provider.id, apiKey: recoveredKey,
  })).ok);
  assert.deepEqual(readFileSync(secret), Buffer.alloc(32, 7));
  assert.ok((await host.services.providerService.list()).find(p => p.id === second.provider.id)?.apiKeyUnavailable);
  await host.dispose();
  writeFileSync(secret, original);
  host = await start();
  assert.deepEqual(await host.services.sessionService.rows({ sessionId: session.id }), rows);
  for (const id of [first.provider.id, second.provider.id]) {
    assert.ok((await host.services.providerService.connectCloudModel({ ...cloud, providerId: id })).ok);
  }
  assert.deepEqual(requests.slice(-2), ["Bearer " + recoveredKey, "Bearer " + secondKey]);
});

async function waitFor(check: () => boolean | Promise<boolean>, description: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() >= deadline) assert.fail(description);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("cloud setup protects saved credentials and runs an approved tool through the selected SDK model", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "vela-cloud-setup-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const [clientTransport, transport] = createLoopbackPair();
  const host = await createHost(transport, {
    userDataDir: root,
    homeDirectory: root,
    platform: "test",
    version: "test",
  });
  const peer = new RpcPeer(clientTransport);
  const channels = new ChannelClient(peer);
  const provider = ProxyChannel.toService<IProviderService>(
    channels.getChannel(IProviderService.channelName),
  );
  t.after(async () => {
    channels.dispose();
    peer.dispose();
    await host.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  let rejectKey = true;
  const fileName = "receipt.txt";
  const fileContent = "created through the cloud model\n";
  const toolCallId = "call_write_receipt";
  const userPrompt = "Create receipt.txt in this project.";
  const requests: Array<{ url: string; key: string | null; model: string }> =
    [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string | URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const body = JSON.parse(String(init.body));
      const anthropic = String(url).endsWith("/messages");
      requests.push({
        url: String(url),
        key: headers.get(anthropic ? "x-api-key" : "authorization"),
        model: body.model,
      });
      assert.equal(init.redirect, "error");
      if (rejectKey) {
        return Response.json(
          {
            error: {
              message: "sensitive-provider-response",
              type: "authentication_error",
            },
          },
          { status: 401 },
        );
      }
      if (anthropic) {
        const events = [
          {
            type: "message_start",
            message: {
              id: "msg",
              type: "message",
              role: "assistant",
              model: body.model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 2, output_tokens: 0 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "OK" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ];
        return streamed(
          events
            .map(
              (e) =>
                "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n",
            )
            .join(""),
        );
      }
      let delta: Record<string, unknown> = { content: "OK" };
      let finishReason = "stop";
      // The wizard probe has no tools. Only the first real conversation asks for a write.
      if (body.model === "model-b" && body.tools?.length) {
        const last = body.messages.at(-1);
        if (last.role === "tool") {
          assert.equal(last.tool_call_id, toolCallId);
          const output = JSON.parse(last.content);
          assert.equal(output.ok, true);
          const result = JSON.parse(output.text);
          assert.deepEqual(result, { filePath: fileName, changeType: "create", bytes: Buffer.byteLength(fileContent) });
          delta = { content: `Created ${result.filePath} (${result.bytes} bytes).` };
        } else {
          assert.ok(body.tools.some((tool: { function: { name: string } }) => tool.function.name === "Write"));
          delta = { tool_calls: [{
            index: 0, id: toolCallId, type: "function",
            function: { name: "Write", arguments: JSON.stringify({ file_path: fileName, content: fileContent }) },
          }] };
          finishReason = "tool_calls";
        }
      }
      const chunk = {
        id: "reply",
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      };
      return streamed(
        "data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n",
      );
    },
  );
  const input = {
    name: "Custom",
    kind: "openai-compatible" as const,
    baseUrl: "https://provider.invalid/v1",
    modelId: "model-a",
  };
  const key = "dummy-test-key";
  const failed = await provider.connectCloudModel({ ...input, apiKey: key });
  assert.deepEqual(failed, { ok: false, reason: "authentication" });
  assert.ok(!(await provider.list()).some((p) => p.name === input.name));
  rejectKey = false;
  const first = await provider.connectCloudModel({ ...input, apiKey: key });
  assert.ok(first.ok);
  assert.equal(first.provider.hasApiKey, true);
  assert.ok(!JSON.stringify(first).includes(key));
  assert.deepEqual(requests.at(-1), {
    url: "https://provider.invalid/v1/chat/completions",
    key: "Bearer " + key,
    model: "model-a",
  });

  const second = await provider.connectCloudModel({
    ...input,
    providerId: first.provider.id,
    modelId: "model-b",
  });
  assert.ok(second.ok);
  assert.deepEqual(
    second.provider.models.map((m) => m.id),
    ["model-a", "model-b"],
  );
  assert.equal(requests.at(-1)?.key, "Bearer " + key);
  const count = requests.length;
  const changed = await provider.connectCloudModel({
    ...input,
    providerId: first.provider.id,
    baseUrl: "https://other.invalid/v1",
  });
  assert.deepEqual(changed, { ok: false, reason: "endpoint-changed" });
  await assert.rejects(provider.upsert({
    id: first.provider.id, name: input.name, kind: input.kind,
    baseUrl: "https://other.invalid/v1",
  }), /API Key/);
  assert.equal((await provider.list()).find((p) => p.id === first.provider.id)?.baseUrl, input.baseUrl);
  assert.equal(requests.length, count);

  const projects = ProxyChannel.toService<IProjectService>(channels.getChannel(IProjectService.channelName));
  const sessions = ProxyChannel.toService<ISessionService>(channels.getChannel(ISessionService.channelName));
  const agent = ProxyChannel.toService<IAgentService>(channels.getChannel(IAgentService.channelName));
  const project = await projects.add({ rootPath: workspace });
  const session = await sessions.create({
    projectId: project.id, model: { providerId: second.provider.id, modelId: "model-b" },
  });
  assert.deepEqual(session.model, { providerId: second.provider.id, modelId: "model-b" });
  let permission: PendingInteraction | undefined;
  const inbox: ApprovalInboxSnapshot[] = [];
  const inboxSub = agent.onDynamicApprovalInbox({})((snapshot) => inbox.push(snapshot));
  const subscription = agent.onDynamicSessionEvent({ sessionId: session.id })((frame) => {
    if (frame.payload.kind !== "deltas") return;
    for (const delta of frame.payload.deltas) {
      if (delta.op === "state.updated" && delta.patch.pendingInteractions?.length) {
        permission = delta.patch.pendingInteractions[0];
      }
    }
  });
  await agent.send({ sessionId: session.id, text: userPrompt });
  await waitFor(() => !!permission, "no permission request reached the renderer");
  assert.ok(permission);
  const ref = { sessionId: session.id, interactionId: permission.interactionId };
  await waitFor(() => inbox.length === 2, "global approval stream did not publish the request");
  assert.deepEqual(inbox, [{ requests: [] }, { requests: [ref], added: ref }]);
  await assert.rejects(sessions.patch({ sessionId: session.id, archived: true }), /session.active-work/);
  await assert.rejects(projects.remove({ projectId: project.id }), /project.active-work/);
  const reconnected: ApprovalInboxSnapshot[] = [];
  const replay = agent.onDynamicApprovalInbox({})((snapshot) => reconnected.push(snapshot));
  await waitFor(() => reconnected.length > 0, "missing approval snapshot on reconnect");
  assert.deepEqual(reconnected, [{ requests: [ref] }]);
  replay.dispose();
  assert.equal(permission.payload.toolName, "Write");
  assert.equal(existsSync(join(workspace, fileName)), false);
  assert.equal(requests.length, count + 1);
  await agent.respondPermission({ sessionId: session.id, interactionId: permission.interactionId, decision: "allow" });
  await waitFor(async () => (await sessions.list({ projectId: project.id }))[0]?.phase === "completedSuccess",
    "first conversation did not finish after tool approval");
  subscription.dispose();
  assert.deepEqual(inbox.at(-1), { requests: [] });
  inboxSub.dispose();
  assert.equal(readFileSync(join(workspace, fileName), "utf8"), fileContent);
  assert.deepEqual(requests.slice(count), Array(2).fill({
    url: input.baseUrl + "/chat/completions", key: "Bearer " + key, model: "model-b",
  }));
  // A new renderer subscription must rebuild the history from persisted rows.
  let snapshot: ConversationSnapshot | undefined;
  const reopened = agent.onDynamicSessionEvent({ sessionId: session.id })(frame => {
    if (frame.payload.kind === "snapshot") snapshot = frame.payload;
  });
  await waitFor(() => !!snapshot, "reopened conversation did not receive a snapshot");
  reopened.dispose();
  assert.ok(snapshot);
  assert.deepEqual(snapshot.pendingInteractions, []);
  assert.deepEqual(snapshot.rows.window, await sessions.rows({ sessionId: session.id }));
  assert.deepEqual(snapshot.rows.window.flatMap(row => row.kind === "userInput" ? [row.text] : []), [userPrompt]);
  const toolRow = snapshot.rows.window.find(row => row.kind === "toolCall");
  assert.ok(toolRow?.kind === "toolCall");
  assert.equal(toolRow.toolCallId, toolCallId);
  assert.equal(toolRow.status, "success");
  assert.deepEqual(snapshot.rows.window.flatMap(row => row.kind === "assistantText" ? [row.text] : []),
    [`Created ${fileName} (${Buffer.byteLength(fileContent)} bytes).`]);
  for (const models of [
    second.provider.models.map((m) => ({ ...m, enabled: m.id !== "model-b" })),
    second.provider.models.filter((m) => m.id !== "model-b"),
  ]) {
    await provider.upsert({ id: first.provider.id, name: input.name, kind: input.kind, baseUrl: input.baseUrl, models });
    await assert.rejects(agent.send({ sessionId: session.id, text: "requires a new selection" }), /provider.model-unavailable/);
    assert.equal(requests.length, count + 2);
  }
  await sessions.patch({ sessionId: session.id, model: { providerId: first.provider.id, modelId: "model-a" } });
  await agent.send({ sessionId: session.id, text: "use the replacement" });
  await waitFor(async () => (await sessions.list({ projectId: project.id }))[0]?.phase === "completedSuccess",
    "conversation after switching model did not complete");
  assert.equal(requests.at(-1)?.model, "model-a");

  assert.ok(
    (
      await provider.connectCloudModel({
        name: "Anthropic",
        providerId: "anthropic",
        modelId: "claude-test",
        kind: "anthropic",
        baseUrl: null,
        apiKey: key,
      })
    ).ok,
  );
  assert.deepEqual(requests.at(-1), {
    url: "https://api.anthropic.com/v1/messages",
    key,
    model: "claude-test",
  });
});

test("preferred model round-trips through Host setting; bad shapes are rejected (audit A2)", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "vela-preferred-model-"));
  const [clientTransport, transport] = createLoopbackPair();
  const host = await createHost(transport, {
    userDataDir: root, homeDirectory: root, platform: "test", version: "test",
  });
  const peer = new RpcPeer(clientTransport);
  const channels = new ChannelClient(peer);
  const provider = ProxyChannel.toService<IProviderService>(
    channels.getChannel(IProviderService.channelName),
  );
  t.after(async () => {
    channels.dispose();
    peer.dispose();
    await host.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  // 初始无偏好。
  assert.equal(await provider.getPreferredModel(), null);

  const model = { providerId: "cloud", modelId: "verified" };
  await provider.setPreferredModel({ value: JSON.stringify(model) });
  assert.deepEqual(JSON.parse((await provider.getPreferredModel())!), model);

  // 坏形状在 Host 侧 schema 校验拒绝，不落脏数据。
  await assert.rejects(provider.setPreferredModel({ value: '{"providerId":123}' }));

  // 清除偏好回到缺席。
  await provider.setPreferredModel({ value: null });
  assert.equal(await provider.getPreferredModel(), null);
});
